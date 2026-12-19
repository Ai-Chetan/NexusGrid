"""API v1 views.

Access is decided in one place (api_v1/access.py):
  * every signed-in view derives from ``ScopedAPIView`` and declares the roles
    it serves (``roles`` or ``role_policy``); undeclared means closed;
  * every queryset goes through ``self.scope`` so Lab Incharges and Lab
    Assistants only reach their assigned labs. Out-of-scope ids are 404.
See Documentation/ROLE_ACCESS.md.
"""
import hashlib
import hmac
import logging
import secrets
from datetime import timedelta

from django.contrib.auth import authenticate, login, logout
from django.core.cache import cache
from django.db import transaction
from django.db.models import Count, F, Q
from django.http import JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone
from rest_framework import status
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from api_v1.models import Notification
from faults.models import FaultReport, ResolutionFeedback
from login_manager.models import Role, User
from monitoring import release, remote
from monitoring.models import AgentCredential, MachineActivity, SystemCurrent, SystemInfo
from resources.models import EquipmentRequest, ResourceRequest
from system_layout.models import (
    ALLOWED_CHILDREN, SYSTEM_TYPES, Lab, LabAssignment, LayoutItem, MaintenancePlan, MaintenanceVisit, MonitoringConfig,
    PrivilegesConfig,
    System,
)

from .access import (
    ADMIN, ADMIN_ASSISTANT, ADMIN_ONLY, ANY_ACCOUNT, ASSISTANT, ASSISTANT_ONLY, INCHARGE, LAB_STAFF,
    WORKING_ROLES, Scope, ScopedAPIView, get_scope,
)
from .serializers import (
    AdminNotificationCreateSerializer, EquipmentInputSerializer, EquipmentRequestSerializer,
    EquipmentStatusSerializer, FaultReportCreateSerializer, FaultReportSerializer,
    FaultStatusUpdateSerializer, lab_assistant_names, LabAssignmentCreateSerializer, LabAssignmentInputSerializer,
    LabAssignmentSerializer, LabSerializer, LabUpdateSerializer, LayoutItemCreateSerializer,
    LayoutItemSerializer, LayoutItemUpdateSerializer, MonitoringConfigSerializer,
    MachineActivitySerializer, MaintenancePlanInputSerializer, NotificationSerializer, PrivilegesConfigSerializer, ResolutionFeedbackSerializer, ResourceCreateSerializer,
    RemoteActionInputSerializer, RemoteCommandSerializer, ResourceForwardSerializer,
    ResourceRequestSerializer, ResourceStatusUpdateSerializer, SystemInfoSerializer,
    SystemInfoSummarySerializer, SystemSerializer, UserSerializer, UserUpdateSerializer,
    user_lab_names,
)
from .services.notifications import admin_user_ids, create_notifications, lab_assistant_ids_for_lab
from .services.uptime import calculate_daily_uptime as _calculate_daily_uptime  # noqa: F401 (monitoring ingest imports it)
from .services.uptime import _boot_keys, intraday_blocks

logger = logging.getLogger(__name__)

OPEN_FAULT_STATUSES = ('unaddressed', 'in-progress', 'scheduled')

# ─── Shared helpers ──────────────────────────────────────────────────────────


def _as_str(value):
    return '' if value is None else str(value).strip()


def _int_or_none(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _parse_date(value):
    """YYYY-MM-DD to a date, or None for anything else (bad input is ignored, never a 500)."""
    from datetime import date
    try:
        return date.fromisoformat(_as_str(value)[:10]) if value else None
    except ValueError:
        return None


def _rate_limit_exceeded(key, limit, window_seconds):
    """Cache-backed fixed-window counter. Returns True when over the limit."""
    try:
        count = cache.get(key) or 0
        if count >= limit:
            return True
        cache.set(key, count + 1, window_seconds)
        return False
    except Exception:
        return False


def _client_ip(request):
    return getattr(request, 'REMOTE_ADDR', '') or request.META.get('REMOTE_ADDR', '') or 'unknown'


def _system_code(system_id):
    return f'NGSYS-{system_id}'


class StandardPagination(PageNumberPagination):
    page_size = 15
    max_page_size = 100
    page_size_query_param = 'page_size'

    def get_paginated_response(self, data):
        return Response({
            'count': self.page.paginator.count,
            'page': self.page.number,
            'page_size': self.get_page_size(self.request),
            'total_pages': self.page.paginator.num_pages,
            'results': data,
        })


def _paginate(request, qs, serialize, page_size=15):
    """One page of qs. A page past the end gives the last page (e.g. after deleting its only row);
    ?highlight=<pk> gives the page that holds that row, so links from notifications land on it."""
    from django.core.paginator import Paginator

    paginator = StandardPagination()
    paginator.page_size = page_size
    size = paginator.get_page_size(request) or page_size
    pages = Paginator(qs, size)
    number = max(1, _int_or_none(request.GET.get('page')) or 1)
    highlight = _int_or_none(request.GET.get('highlight'))
    if highlight is not None:
        pks = list(qs.values_list('pk', flat=True)[:20000])
        if highlight in pks:
            number = pks.index(highlight) // size + 1
    number = min(number, max(1, pages.num_pages))
    paginator.request = request
    paginator.page = pages.page(number)
    return paginator.get_paginated_response(serialize(list(paginator.page)))


def _labs_for_user(user):
    """Active labs for /me so the app can land scoped users in their labs."""
    if user.role not in LAB_STAFF:
        return []
    return [
        {'id': lab_id, 'name': name, 'room_id': room_id}
        for lab_id, name, room_id in LabAssignment.active_qs()
        .filter(user=user)
        .order_by('lab__lab_name')
        .values_list('lab_id', 'lab__lab_name', 'lab__layout_item_id')
        .distinct()
    ]


def _me_payload(user):
    return {'user': UserSerializer(user).data, 'labs': _labs_for_user(user)}


# ─── CSRF / public ───────────────────────────────────────────────────────────

def get_csrf_token(request):
    return JsonResponse({'csrfToken': get_token(request)})


CONTACT_TOPICS = {
    'demo': 'Request a demo', 'pricing': 'Pricing / licensing', 'support': 'Technical support',
    'feature': 'Feature request', 'other': 'Other',
}


class ContactView(APIView):
    """Landing-page contact form: validated, throttled, mailed to ADMINS."""
    permission_classes = [AllowAny]

    def post(self, request):
        from django.conf import settings
        from django.core.exceptions import ValidationError as DjangoValidationError
        from django.core.mail import EmailMessage
        from django.core.validators import validate_email

        if not getattr(settings, 'CONTACT_FORM_ENABLED', False):
            return Response({'detail': 'Contact form is currently unavailable.'}, status=503)
        name = _as_str(request.data.get('name', ''))
        email = _as_str(request.data.get('email', ''))
        topic = _as_str(request.data.get('subject', ''))
        message = _as_str(request.data.get('message', ''))
        errors = {}
        if not name:
            errors['name'] = 'Please enter your name.'
        elif len(name) > 100:
            errors['name'] = 'Name must be at most 100 characters.'
        try:
            validate_email(email)
            if len(email) > 254:
                raise DjangoValidationError('too long')
        except DjangoValidationError:
            errors['email'] = 'Please enter a valid e-mail address.'
        if topic and topic not in CONTACT_TOPICS:
            errors['subject'] = 'Choose one of the listed topics.'
        if not message:
            errors['message'] = 'Please write a message.'
        elif len(message) > 5000:
            errors['message'] = f'The message is {len(message)} characters long; the limit is 5000.'
        if errors:
            return Response(errors, status=400)
        # Only messages that could be sent count toward the limit (typos must not lock a visitor out).
        if _rate_limit_exceeded(f'contact:{_client_ip(request)}', 5, 3600):
            return Response({'detail': 'You have sent several messages in the last hour. Please try again later.'}, status=429)
        recipients = [addr for _, addr in getattr(settings, 'ADMINS', []) if addr]
        if not recipients:
            return Response({'detail': 'Contact form is currently unavailable.'}, status=503)
        subject = CONTACT_TOPICS.get(topic, 'General enquiry')
        try:
            EmailMessage(f'[NexusGrid contact] {subject}', f'From: {name} <{email}>\nTopic: {subject}\n\n{message}',
                         settings.DEFAULT_FROM_EMAIL, recipients, reply_to=[email]).send(fail_silently=False)
        except Exception:
            logger.warning('contact.mail_failed email=%s', email)
            return Response({'detail': 'Could not send your message. Please try again.'}, status=503)
        return Response({'detail': 'Message sent.'}, status=201)


# ─── Auth ────────────────────────────────────────────────────────────────────
# Accounts are created only by administrators (users/create/). There is no
# public registration or signup endpoint.

class LoginView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        username = _as_str(request.data.get('username', ''))
        password = request.data.get('password', '') or ''
        # Username (any case) or e-mail; one lockout counter per account, whichever is typed.
        account = (User.objects.filter(username__iexact=username).first()
                   or User.objects.filter(email__iexact=username).first()) if username else None
        throttle_key = f'login:{_client_ip(request)}:' + (f'user{account.pk}' if account else username.lower())
        try:
            if (cache.get(throttle_key) or 0) >= 10:
                logger.warning('auth.login.throttled ip=%s username=%s', _client_ip(request), username)
                return Response({'detail': 'Too many failed attempts. Try again later.'}, status=429)
        except Exception:
            pass
        user = authenticate(request, username=account.username, password=password) if account else None
        if user:
            cache.delete(throttle_key)
            login(request, user)
            return Response(_me_payload(user))
        try:
            cache.set(throttle_key, (cache.get(throttle_key) or 0) + 1, 900)
        except Exception:
            pass
        logger.warning('auth.login.failed ip=%s username=%s', _client_ip(request), username)
        return Response({'detail': 'Invalid credentials.'}, status=status.HTTP_401_UNAUTHORIZED)


_FORGOT_OTP_KEY = 'forgot_otp_data'
OTP_MAX_ATTEMPTS = 5          # total wrong guesses per email per window
OTP_ATTEMPT_WINDOW = 15 * 60  # seconds; re-requesting a code never resets this
OTP_REQUEST_COOLDOWN = 60     # seconds between OTP requests per email


def _send_otp_email(to_email: str, otp: str, subject: str, body_intro: str):
    from django.core.mail import send_mail
    message = (
        f"{body_intro}\n\n"
        f"    {otp}\n\n"
        f"This code expires in 5 minutes. Do not share it with anyone.\n\n"
        f"If you did not request this, please ignore this email."
    )
    send_mail(subject, message, None, [to_email], fail_silently=False)


def _otp_hash(otp):
    return hashlib.sha256(otp.encode()).hexdigest()


def _otp_attempt_key(purpose, email):
    return f'otp_attempts:{purpose}:{email.lower()}'


def _otp_cooldown_key(purpose, email):
    return f'otp_cooldown:{purpose}:{email.lower()}'


def _otp_generate(purpose, email):
    """Mint a code, honour the per-email cooldown, preserve attempt count."""
    cooldown_key = _otp_cooldown_key(purpose, email)
    if cache.get(cooldown_key):
        return None
    cache.set(cooldown_key, 1, OTP_REQUEST_COOLDOWN)
    attempts_key = _otp_attempt_key(purpose, email)
    if cache.get(attempts_key) is None:
        cache.set(attempts_key, 0, OTP_ATTEMPT_WINDOW)
    return f'{secrets.randbelow(900000) + 100000:06d}'


def _otp_too_many_attempts(purpose, email):
    return (cache.get(_otp_attempt_key(purpose, email)) or 0) >= OTP_MAX_ATTEMPTS


def _otp_record_failed_attempt(purpose, email):
    key = _otp_attempt_key(purpose, email)
    cache.set(key, (cache.get(key) or 0) + 1, OTP_ATTEMPT_WINDOW)


def _otp_clear(purpose, email):
    cache.delete(_otp_attempt_key(purpose, email))
    cache.delete(_otp_cooldown_key(purpose, email))


class ForgotPasswordRequestView(APIView):
    """Step 1 of forgot-password: find user by email and send OTP."""
    permission_classes = [AllowAny]

    def post(self, request):
        from datetime import datetime, timedelta

        from django.core.exceptions import ValidationError as DjangoValidationError
        from django.core.validators import validate_email as dj_validate_email

        email = _as_str(request.data.get('email', '')).lower()
        if not email:
            return Response({'email': 'Email is required.'}, status=400)
        try:
            dj_validate_email(email)
        except DjangoValidationError:
            return Response({'email': 'Enter a valid email address.'}, status=400)

        user = User.objects.filter(email__iexact=email).first()
        if user is None:
            # Don't reveal whether email exists — generic message
            return Response({'detail': 'OTP sent to your email address if an account exists.'})

        if _rate_limit_exceeded(f'otp_req_ip:{_client_ip(request)}', 10, 3600):
            return Response({'detail': 'Too many OTP requests. Try again later.'}, status=429)
        otp = _otp_generate('forgot', email)
        if otp is None:
            return Response({'detail': 'Please wait before requesting another code.'}, status=429)
        request.session[_FORGOT_OTP_KEY] = {
            'otp_hash': _otp_hash(otp),
            'email': user.email,
            'user_id': user.pk,
            'expires_at': (datetime.now() + timedelta(minutes=5)).timestamp(),
        }
        request.session.modified = True
        try:
            _send_otp_email(user.email, otp, subject='NexusGrid — Password Reset OTP',
                            body_intro=f"Hi {user.username},\n\nYour NexusGrid password reset code is:")
        except Exception:
            del request.session[_FORGOT_OTP_KEY]
            return Response({'detail': 'Failed to send OTP email. Please try again.'}, status=503)
        return Response({'detail': 'OTP sent to your email address if an account exists.'})


class ForgotPasswordVerifyView(APIView):
    """Step 2 of forgot-password: verify OTP and set new password."""
    permission_classes = [AllowAny]

    def post(self, request):
        from datetime import datetime

        otp_data = request.session.get(_FORGOT_OTP_KEY)
        if not otp_data:
            return Response({'detail': 'No pending reset. Please request a new OTP.'}, status=400)
        if datetime.now().timestamp() > otp_data['expires_at']:
            del request.session[_FORGOT_OTP_KEY]
            return Response({'detail': 'OTP has expired. Please request a new one.'}, status=400)
        email = otp_data.get('email', '')
        if _otp_too_many_attempts('forgot', email):
            del request.session[_FORGOT_OTP_KEY]
            logger.warning('auth.forgot_otp.too_many_attempts email=%s', email)
            return Response({'detail': 'Too many failed attempts. Please try again later.'}, status=429)

        submitted_otp = _as_str(request.data.get('otp', ''))
        new_password = request.data.get('new_password', '') or ''
        confirm_password = request.data.get('confirm_password', '') or ''
        if not hmac.compare_digest(_otp_hash(submitted_otp), otp_data.get('otp_hash', '')):
            _otp_record_failed_attempt('forgot', email)
            remaining = OTP_MAX_ATTEMPTS - (cache.get(_otp_attempt_key('forgot', email)) or 0)
            return Response({'detail': f'Incorrect OTP. {max(remaining, 0)} attempt(s) remaining.'}, status=400)
        if new_password != confirm_password:
            return Response({'confirm_password': 'Passwords do not match.'}, status=400)
        user = User.objects.filter(pk=otp_data['user_id'], is_active=True).first()
        if user is None:
            del request.session[_FORGOT_OTP_KEY]
            return Response({'detail': 'User not found.'}, status=400)
        problem = _password_problem(new_password, user)
        if problem:
            return Response({'new_password': problem}, status=400)
        user.set_password(new_password)
        user.save()
        del request.session[_FORGOT_OTP_KEY]
        _otp_clear('forgot', email)
        return Response({'detail': 'Password reset successfully. You can now log in.'})


class LogoutView(ScopedAPIView):
    roles = ANY_ACCOUNT

    def post(self, request):
        logout(request)
        return Response({'detail': 'Logged out.'})


class MeView(ScopedAPIView):
    roles = ANY_ACCOUNT

    def get(self, request):
        return Response(_me_payload(request.user))


# ─── Home ────────────────────────────────────────────────────────────────────

class HomeView(ScopedAPIView):
    """Everything one role's home page needs, in one request."""
    roles = WORKING_ROLES

    def get(self, request):
        from .services import home

        builder = {ADMIN: home.admin_home, ASSISTANT: home.assistant_home, INCHARGE: home.incharge_home}
        return Response(builder[request.user.role](self.scope))


# ─── Notifications ───────────────────────────────────────────────────────────

class NotificationListView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'DELETE': WORKING_ROLES, 'POST': ADMIN_ONLY}

    def get(self, request):
        qs = Notification.objects.select_related('created_by').filter(recipient=request.user)
        if request.GET.get('unread', '').strip().lower() in {'1', 'true', 'yes'}:
            qs = qs.filter(is_read=False)
        return _paginate(request, qs, lambda page: NotificationSerializer(page, many=True).data, page_size=20)

    def post(self, request):
        ser = AdminNotificationCreateSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        if _rate_limit_exceeded(f'notify_broadcast:{request.user.id}', 5, 60):
            return Response({'detail': 'Too many broadcasts. Try again later.'}, status=429)
        payload = ser.validated_data
        # Accounts without a role cannot read notifications; don't write rows for them.
        working = User.objects.filter(role__in=WORKING_ROLES, is_active=True)
        if payload.get('send_to_all'):
            recipient_ids = list(working.values_list('id', flat=True))
        else:
            recipient_ids = payload.get('recipient_ids', [])
            existing_ids = set(working.filter(id__in=recipient_ids).values_list('id', flat=True))
            missing = [rid for rid in recipient_ids if rid not in existing_ids]
            if missing:
                return Response({'detail': f'Unknown recipient id(s): {missing}'}, status=400)
        target = payload.get('target_url') or '/app'
        create_notifications(
            recipient_ids=recipient_ids, message=payload['message'], related_to='admin_message',
            related_id=None, target_url=target if target.startswith('/app') else '/app',
            created_by_id=request.user.id,
        )
        return Response({'detail': 'Notification(s) created.'}, status=201)

    def delete(self, request):
        scope = (request.GET.get('scope') or 'all').strip().lower()
        qs = Notification.objects.filter(recipient=request.user)
        if scope == 'unread':
            qs = qs.filter(is_read=False)
        elif scope == 'read':
            qs = qs.filter(is_read=True)
        deleted, _ = qs.delete()
        return Response({'detail': 'Notifications cleared.', 'deleted': deleted, 'scope': scope})


class NotificationDetailView(ScopedAPIView):
    roles = WORKING_ROLES

    def patch(self, request, pk):
        notif = Scope.get_or_404(Notification.objects.filter(recipient=request.user), pk=pk)
        notif.is_read = bool(request.data.get('is_read', True))
        notif.save(update_fields=['is_read'])
        return Response(NotificationSerializer(notif).data)


class NotificationMarkAllReadView(ScopedAPIView):
    roles = WORKING_ROLES

    def post(self, request):
        updated = Notification.objects.filter(recipient=request.user, is_read=False).update(is_read=True)
        return Response({'detail': 'Unread notifications cleared.', 'updated': updated})


# ─── Layout ──────────────────────────────────────────────────────────────────

def _notify_admins_layout_change(user, summary, room_id):
    """Lab Assistant layout edits apply immediately; admins are told what changed."""
    if user.role != ASSISTANT:
        return
    create_notifications(
        recipient_ids=admin_user_ids(),
        message=f'Layout change by {user.username}: {summary}',
        related_to='layout_change',
        related_id=room_id,
        target_url=f'/app/layout/{room_id}' if room_id else '/app/layout',
        created_by_id=user.id,
    )


def _layout_context(scope, item_ids):
    """Status context for these items only (not a scan of every fault in the estate)."""
    item_ids = list(item_ids)
    hosts = {
        (h or '').strip().lower()
        for h in System.objects.filter(layout_item_id__in=item_ids).values_list('host_name', flat=True)
        if h
    }
    return {
        'scope': scope,
        'monitored_hostnames': set(
            SystemCurrent.objects.filter(hostname_key__in=hosts, health_state=SystemCurrent.STATE_ONLINE)
            .values_list('hostname_key', flat=True)
        ),
        'active_fault_layout_ids': set(
            FaultReport.objects.filter(system_name__layout_item_id__in=item_ids, status__in=OPEN_FAULT_STATUSES)
            .values_list('system_name__layout_item_id', flat=True)
        ),
        'pending_resource_layout_ids': set(
            ResourceRequest.objects.filter(system_name__layout_item_id__in=item_ids, status='Pending')
            .values_list('system_name__layout_item_id', flat=True)
        ),
    }


def _serialize_items(scope, items, many=True):
    items = list(items) if many else [items]
    data = LayoutItemSerializer(items, many=True, context=_layout_context(scope, [i.id for i in items])).data
    return data if many else data[0]


def _scoped_breadcrumb(scope, item_id):
    crumbs = LayoutItem.get_breadcrumb(item_id)
    if not scope.is_admin:
        # Start at my room: nothing above it is shown to lab staff.
        start = next((i for i, c in enumerate(crumbs) if c.id in scope.room_ids), None)
        crumbs = [] if start is None else crumbs[start:]
    return [{'id': c.id, 'name': c.name, 'item_type': c.item_type} for c in crumbs]


def _health(st):
    """good / warn / bad / empty, by what someone would do about it."""
    if not st['devices']:
        return 'empty'
    down = st['offline'] + st['broken']
    if st['critical'] or down >= max(1, round(st['devices'] * 0.25)):
        return 'bad'
    if st['faults'] or st['requests'] or down:
        return 'warn'
    return 'good'


def _container_stats(containers):
    """Device health rolled up per room / floor / building, for drawing each level.

    A fixed handful of queries regardless of size: labs, systems, telemetry
    state, faults and requests, all grouped by lab and summed upwards.
    """
    ids = [c.id for c in containers]
    if not ids:
        return {}
    labs = list(
        Lab.objects.filter(
            Q(layout_item_id__in=ids) | Q(layout_item__parent_id__in=ids) | Q(layout_item__parent__parent_id__in=ids)
        ).values('id', 'lab_name', 'layout_item_id', 'layout_item__parent_id', 'layout_item__parent__parent_id',
                 'layout_item__parent__name', 'layout_item__position_x', 'layout_item__position_y')
    )
    lab_ids = [lab['id'] for lab in labs]
    per_lab = {i: {'devices': 0, 'online': 0, 'offline': 0, 'broken': 0, 'faults': 0, 'critical': 0, 'requests': 0} for i in lab_ids}
    systems = list(System.objects.filter(lab_id__in=lab_ids).values('lab_id', 'host_name', 'status'))
    keys = {(s['host_name'] or '').strip().lower() for s in systems if s['host_name']}
    states = dict(SystemCurrent.objects.filter(hostname_key__in=keys).values_list('hostname_key', 'health_state'))
    for s in systems:
        st = per_lab[s['lab_id']]
        st['devices'] += 1
        if s['status'] == 'non-functional':
            st['broken'] += 1
        state = states.get((s['host_name'] or '').strip().lower())
        if state == SystemCurrent.STATE_ONLINE:
            st['online'] += 1
        elif state:
            st['offline'] += 1
    for row in (FaultReport.objects.filter(system_name__lab_id__in=lab_ids, status__in=OPEN_FAULT_STATUSES)
                .values('system_name__lab_id').annotate(n=Count('fault_id'), c=Count('fault_id', filter=Q(risk_factor__gte=4)))):
        per_lab[row['system_name__lab_id']].update(faults=row['n'], critical=row['c'])
    for row in (ResourceRequest.objects.filter(system_name__lab_id__in=lab_ids, status='Pending')
                .values('system_name__lab_id').annotate(n=Count('resource_id'))):
        per_lab[row['system_name__lab_id']]['requests'] = row['n']

    idset = set(ids)
    out = {i: {'devices': 0, 'online': 0, 'offline': 0, 'broken': 0, 'faults': 0, 'critical': 0, 'requests': 0, 'rooms': []} for i in ids}
    for lab in labs:
        st = per_lab[lab['id']]
        for owner in (lab['layout_item_id'], lab['layout_item__parent_id'], lab['layout_item__parent__parent_id']):
            if owner in idset:
                agg = out[owner]
                for k in ('devices', 'online', 'offline', 'broken', 'faults', 'critical', 'requests'):
                    agg[k] += st[k]
                if owner != lab['layout_item_id']:
                    agg['rooms'].append({
                        'id': lab['layout_item_id'], 'name': lab['lab_name'], 'health': _health(st),
                        **{k: st[k] for k in ('devices', 'online', 'offline', 'broken', 'faults', 'requests')},
                        # Where it was placed in Arrange, so drawings keep the same order.
                        'x': lab['layout_item__position_x'] or 0, 'y': lab['layout_item__position_y'] or 0,
                        'floor_id': lab['layout_item__parent_id'], 'floor_name': lab['layout_item__parent__name'],
                    })
    for agg in out.values():
        agg['health'] = _health(agg)
        agg['rooms'].sort(key=lambda r: (r['y'], r['x'], r['name']))
    return out


class LayoutViewView(ScopedAPIView):
    """Everything the layout page needs for one level, in one request.

    ?parent_id= omitted: Admin gets buildings; lab staff get their own rooms.
    """
    roles = WORKING_ROLES

    def get(self, request):
        scope = self.scope
        parent_id = _int_or_none(request.GET.get('parent_id'))
        node = None
        if parent_id is not None:
            node = Scope.get_or_404(scope.layout_items(LayoutItem.objects.select_related('lab')), pk=parent_id)
            if node.item_type in SYSTEM_TYPES:
                return Response({'detail': 'Devices have no layout level.'}, status=400)
            children = LayoutItem.objects.filter(parent=node)
        elif scope.is_admin:
            children = LayoutItem.objects.filter(parent__isnull=True)
        else:
            children = LayoutItem.objects.filter(id__in=scope.room_ids)

        children = list(
            children.select_related('system', 'lab')
            .annotate(child_count=Count('children'))
            .order_by('item_type', 'name')
        )
        ctx = _layout_context(scope, [c.id for c in children])
        stats = _container_stats([c for c in children if c.item_type not in SYSTEM_TYPES])
        hubs = {'network_switch', 'router'}
        rows = []
        for c in children:
            system = getattr(c, 'system', None) if c.item_type in SYSTEM_TYPES else None
            row = {
                'id': c.id, 'name': c.name, 'item_type': c.item_type,
                'x': c.position_x, 'y': c.position_y,
            }
            if c.item_type in SYSTEM_TYPES:
                host = ((system.host_name if system else c.name) or '').strip().lower()
                row.update({
                    'status': system.status if system else None,
                    'online': host in ctx['monitored_hostnames'],
                    'alert': 'fault' if c.id in ctx['active_fault_layout_ids']
                    else 'request' if c.id in ctx['pending_resource_layout_ids'] else None,
                    'system_id': system.id if system else None,
                    'code': _system_code(system.id) if system else None,
                    'hub': c.item_type in hubs,
                })
            else:
                row['child_count'] = c.child_count
                row['stats'] = stats.get(c.id)
                lab = getattr(c, 'lab', None) if c.item_type == 'room' else None
                if lab:
                    row['lab_id'] = lab.id
            rows.append(row)

        child_types = []
        node_type = node.item_type if node else None
        if node is not None or scope.is_admin:
            child_types = [t for t in ALLOWED_CHILDREN.get(node_type, ()) if scope.can_create_under(node, t)]

        lab_payload = None
        if node is not None and node.item_type == 'room':
            lab = getattr(node, 'lab', None)
            if lab:
                lab_payload = {'id': lab.id, 'name': lab.lab_name, 'code': lab.lab_code, 'location': lab.location}
                if scope.is_admin:
                    lab_payload['assignments'] = [
                        {
                            'id': a.id, 'user_id': a.user_id, 'username': a.user.username,
                            'role_type': a.role_type, 'start_date': a.start_date, 'end_date': a.end_date,
                        }
                        # Current and upcoming: an upcoming one counts toward the lab's limit, so it must be visible.
                        for a in LabAssignment.objects.filter(lab=lab).filter(
                            Q(end_date__isnull=True) | Q(end_date__gte=timezone.localdate())
                        ).select_related('user').order_by('start_date', 'id')
                    ]

        return Response({
            'node': {'id': node.id, 'name': node.name, 'item_type': node.item_type} if node else None,
            'crumbs': _scoped_breadcrumb(scope, node.id) if node else [],
            'lab': lab_payload,
            'children': rows,
            'can': {
                'edit': scope.is_admin or bool(child_types),
                'child_types': child_types,
                'assign': scope.is_admin and lab_payload is not None,
            },
        })


class LayoutItemsView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'POST': ADMIN_ASSISTANT}

    def get(self, request):
        scope = self.scope
        parent_id = _int_or_none(request.GET.get('parent_id'))
        qs = scope.layout_items(LayoutItem.objects.select_related('system', 'system__lab', 'lab', 'parent'))
        if parent_id is not None:
            items = qs.filter(parent_id=parent_id)
        elif scope.is_admin:
            items = qs.filter(parent__isnull=True)
        else:
            items = qs.filter(id__in=scope.room_ids)
        return Response(_serialize_items(scope, items))

    def post(self, request):
        from .services.layout_ops import TreeError, create_tree, validate_tree

        scope = self.scope
        ser = LayoutItemCreateSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        parent = ser.validated_data.get('parent')
        if parent is not None and not scope.has_item(parent):
            return Response({'parent': ['Invalid pk - object does not exist.']}, status=400)
        node = {k: v for k, v in ser.validated_data.items() if k != 'parent'}
        try:
            validate_tree(parent, [node], scope)
        except PermissionError:
            return Response({'detail': 'You can only add devices inside your labs.'}, status=403)
        except TreeError as e:
            return Response({'detail': str(e)}, status=400)
        item = create_tree(parent, [node], request.user)[0]
        _notify_admins_layout_change(request.user, f"added {item.item_type} '{item.name}'", parent.id if parent else None)
        item = LayoutItem.objects.select_related('system', 'system__lab', 'lab', 'parent').get(pk=item.pk)
        return Response(_serialize_items(scope, item, many=False), status=201)


class LayoutBulkView(ScopedAPIView):
    """Quick build / paste (POST) and save staged edits (PATCH) in one atomic call."""
    roles = ADMIN_ASSISTANT

    def post(self, request):
        from .services.layout_ops import TreeError, create_tree, validate_tree

        scope = self.scope
        parent_id = request.data.get('parent')
        parent = None
        if parent_id is not None:
            parent = scope.layout_items().filter(pk=_int_or_none(parent_id)).first()
            if parent is None:
                return Response({'parent': ['Invalid pk - object does not exist.']}, status=400)
        nodes = request.data.get('items')
        try:
            count = validate_tree(parent, nodes, scope)
        except PermissionError:
            return Response({'detail': 'You can only add devices inside your labs.'}, status=403)
        except TreeError as e:
            return Response({'detail': str(e)}, status=400)
        created = create_tree(parent, nodes, request.user)
        _notify_admins_layout_change(request.user, f'added {count} item(s)', parent.id if parent else None)
        return Response({'created': count, 'ids': [c.id for c in created]}, status=201)

    def patch(self, request):
        """Body: {updates: [{id, name?, position_x?, position_y?}], deletes: [id, ...]}"""
        scope = self.scope
        updates = request.data.get('updates') or []
        deletes = request.data.get('deletes') or []
        if not isinstance(updates, list) or not isinstance(deletes, list):
            return Response({'detail': 'updates and deletes must be lists.'}, status=400)
        if len(updates) + len(deletes) > 5000:
            return Response({'detail': 'Too many changes in one save.'}, status=400)
        ids = {_int_or_none(u.get('id')) for u in updates if isinstance(u, dict)} | {_int_or_none(d) for d in deletes}
        ids.discard(None)
        items = {i.id: i for i in LayoutItem.objects.filter(id__in=ids).select_related('system', 'lab')}
        for item_id in ids:
            item = items.get(item_id)
            if item is None or not scope.has_item(item):
                return Response({'detail': f'Item {item_id} not found.'}, status=404)
            if not scope.can_edit_item(item):
                return Response({'detail': 'You can only change devices inside your labs.'}, status=403)

        from .services.layout_ops import host_name_clash

        # Devices that get a new name, or go away, free their old name for the others in this save.
        delete_ids = {_int_or_none(d) for d in deletes}
        renames = {}
        for u in updates:
            item = items.get(_int_or_none(u.get('id')))
            if item is None:
                return Response({'detail': 'Each update needs an id.'}, status=400)
            name = u.get('name')
            if item.item_type in SYSTEM_TYPES and isinstance(name, str) and name.strip() != item.name:
                renames[item.id] = name.strip()
        refusal = _history_refusal(scope, [items[i] for i in delete_ids if i in items])
        if refusal:
            return Response({'detail': refusal}, status=403)
        if renames:
            freed = [items[i].system.id for i in (set(renames) | delete_ids)
                     if i in items and getattr(items[i], 'system', None)]
            clash = host_name_clash(renames.values(), scope, keep_out_ids=freed)
            if clash:
                return Response({'detail': clash}, status=400)

        now = timezone.now()
        moved = renamed = 0
        with transaction.atomic():
            for d in deletes:
                _delete_layout_item(items[_int_or_none(d)])
            if renames:
                # Clear the old names first so that two devices can swap names.
                for item_id in renames:
                    System.objects.filter(layout_item_id=item_id).update(host_name=f'__renaming_{item_id}')
            for u in updates:
                item = items[_int_or_none(u.get('id'))]
                if item.id in delete_ids:
                    continue
                before = (item.name, item.position_x, item.position_y)
                ser = LayoutItemUpdateSerializer(item, data=u, partial=True)
                if not ser.is_valid():
                    transaction.set_rollback(True)
                    return Response({'detail': f'{item.name}: {_first_error(ser.errors)}'}, status=400)
                ser.save()
                if item.name != before[0]:
                    renamed += 1
                    _sync_names(item, request.user, now)
                elif (item.position_x, item.position_y) != before[1:]:
                    moved += 1
        rooms = {i.parent_id if i.item_type in SYSTEM_TYPES else i.id for i in items.values()}
        if moved or renamed or deletes:
            parts = [f'{n} {label}' for n, label in ((moved, 'moved'), (renamed, 'renamed'), (len(deletes), 'deleted')) if n]
            _notify_admins_layout_change(request.user, ', '.join(parts), next(iter(rooms)) if len(rooms) == 1 else None)
        return Response({'updated': moved + renamed, 'deleted': len(deletes)})


def _first_error(errors):
    """One readable message from serializer errors."""
    if isinstance(errors, dict):
        for value in errors.values():
            return _first_error(value)
    if isinstance(errors, list) and errors:
        return _first_error(errors[0])
    return str(errors)


def _sync_names(item, user, now):
    """Keep Lab.lab_name / Lab.location / System.host_name in step with a renamed layout item."""
    if item.item_type == 'room':
        Lab.objects.filter(layout_item=item).update(lab_name=item.name)
    elif item.item_type in SYSTEM_TYPES:
        System.objects.filter(layout_item=item).update(host_name=item.name, updated_at=now, updated_by=user)
    else:
        # A building or floor: the labs below it carry its name in their location.
        for lab in Lab.objects.filter(Q(layout_item__parent=item) | Q(layout_item__parent__parent=item)).select_related('layout_item'):
            lab.location = ' > '.join(a.name for a in lab.layout_item.get_ancestors()) or 'Unknown'
            lab.save(update_fields=['location'])


def _delete_impact(items):
    """What deleting these layout items (and everything inside them) takes with it."""
    ids = [i.id for i in items]
    under = Q(layout_item_id__in=ids) | Q(layout_item__parent_id__in=ids) | Q(layout_item__parent__parent_id__in=ids) \
        | Q(layout_item__parent__parent__parent_id__in=ids)
    systems = System.objects.filter(under)
    labs = Lab.objects.filter(Q(layout_item_id__in=ids) | Q(layout_item__parent_id__in=ids) | Q(layout_item__parent__parent_id__in=ids))
    return {
        'devices': systems.count(),
        'labs': labs.count(),
        'faults': FaultReport.objects.filter(system_name__in=systems).count(),
        'requests': ResourceRequest.objects.filter(system_name__in=systems).count(),
        'assignments': LabAssignment.objects.filter(lab__in=labs).count(),
        'maintenance_plans': MaintenancePlan.objects.filter(lab__in=labs).count(),
    }


def _history_refusal(scope, items):
    """Lab assistants may not delete devices that have fault or request history (admins decide)."""
    if scope.is_admin:
        return None
    impact = _delete_impact(items)
    if impact['faults'] or impact['requests']:
        return (f"These devices have {impact['faults']} fault report(s) and {impact['requests']} request(s) on record, "
                'which would be deleted with them. Ask an administrator to remove them.')
    return None


def _delete_layout_item(item):
    """Delete an item and its subtree, removing telemetry for any machines in it."""
    hosts = list(
        System.objects.filter(Q(layout_item=item) | Q(layout_item__parent=item) | Q(layout_item__parent__parent=item)
                              | Q(layout_item__parent__parent__parent=item))
        .exclude(host_name__isnull=True).exclude(host_name='')
        .values_list('host_name', flat=True)
    )
    keys = {h.strip().lower() for h in hosts}
    if keys:
        from django.db.models.functions import Lower
        SystemCurrent.objects.filter(hostname_key__in=keys).delete()
        SystemInfo.objects.annotate(_host=Lower('hostname')).filter(_host__in=keys).delete()
    item.delete()


class LayoutItemDetailView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'PATCH': ADMIN_ASSISTANT, 'DELETE': ADMIN_ASSISTANT}

    def _get(self, pk):
        return Scope.get_or_404(self.scope.layout_items(LayoutItem.objects.select_related('system', 'system__lab', 'lab', 'parent')), pk=pk)

    def get(self, request, pk):
        return Response(_serialize_items(self.scope, self._get(pk), many=False))

    def patch(self, request, pk):
        item = self._get(pk)
        if not self.scope.can_edit_item(item):
            return Response({'detail': 'You can only change devices inside your labs.'}, status=403)
        ser = LayoutItemUpdateSerializer(item, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        new_name = ser.validated_data.get('name')
        if item.item_type in SYSTEM_TYPES and new_name and new_name.strip() != item.name:
            from .services.layout_ops import host_name_clash
            system = getattr(item, 'system', None)
            clash = host_name_clash([new_name.strip()], self.scope, keep_out_ids=[system.id] if system else [])
            if clash:
                return Response({'detail': clash}, status=400)
        with transaction.atomic():
            old_name = item.name
            ser.save()
            if item.name != old_name:
                _sync_names(item, request.user, timezone.now())
        _notify_admins_layout_change(request.user, f"updated {item.item_type} '{item.name}'", item.parent_id)
        return Response(_serialize_items(self.scope, self._get(pk), many=False))

    def delete(self, request, pk):
        item = self._get(pk)
        if not self.scope.can_edit_item(item):
            return Response({'detail': 'You can only change devices inside your labs.'}, status=403)
        # Blast-radius guard (AUD-DATA-002): never cascade-delete a subtree silently.
        child_count = item.children.count()
        if child_count and _as_str(request.query_params.get('force', '')) != 'true':
            return Response(
                {'detail': f'This item has {child_count} direct child item(s). Pass ?force=true to delete the whole subtree.'},
                status=400,
            )
        refusal = _history_refusal(self.scope, [item])
        if refusal:
            return Response({'detail': refusal}, status=403)
        summary, room_id = f"deleted {item.item_type} '{item.name}'", item.parent_id
        with transaction.atomic():
            _delete_layout_item(item)
        transaction.on_commit(lambda: _notify_admins_layout_change(request.user, summary, room_id))
        return Response(status=204)


class LayoutDeleteImpactView(ScopedAPIView):
    """GET ?ids=1,2: what a delete of these items would remove, for the confirmation dialog."""
    roles = ADMIN_ASSISTANT

    def get(self, request):
        ids = {_int_or_none(x) for x in _as_str(request.GET.get('ids', '')).split(',')}
        ids.discard(None)
        items = list(self.scope.layout_items().filter(id__in=list(ids)[:5000]))
        refusal = _history_refusal(self.scope, items)
        return Response({**_delete_impact(items), 'allowed': refusal is None, 'detail': refusal})


class LayoutBreadcrumbView(ScopedAPIView):
    roles = WORKING_ROLES

    def get(self, request, pk):
        Scope.get_or_404(self.scope.layout_items(), pk=pk)
        return Response(_scoped_breadcrumb(self.scope, pk))


# ─── Systems & labs ──────────────────────────────────────────────────────────

def _system_row(s):
    return {
        'id': s.id,
        'unique_code': _system_code(s.id),
        'layout_item_id': s.layout_item_id,
        'host_name': s.host_name or (s.layout_item.name if s.layout_item_id else 'Unknown'),
        'lab_name': s.lab.lab_name if s.lab_id else None,
        'lab_id': s.lab_id,
        'status': s.status,
    }


class SystemsListView(ScopedAPIView):
    """Every system in scope, for pickers. Complete list: no silent 100-row cap."""
    roles = WORKING_ROLES

    def get(self, request):
        qs = self.scope.systems(System.objects.select_related('lab', 'layout_item')).order_by('lab__lab_name', 'host_name', 'id')
        lab_id = _int_or_none(request.GET.get('lab_id'))
        if lab_id is not None:
            qs = qs.filter(lab_id=lab_id)
        rows = [_system_row(s) for s in qs]
        return Response({'count': len(rows), 'results': rows})


class SystemLookupView(ScopedAPIView):
    """Resolve a scanned QR code (NGSYS-<id>) to a machine page, within scope."""
    roles = WORKING_ROLES

    def get(self, request):
        code = _as_str(request.GET.get('code')).upper()
        system_id = _int_or_none(code[len('NGSYS-'):]) if code.startswith('NGSYS-') else _int_or_none(code)
        if system_id is None:
            return Response({'detail': 'Invalid code.'}, status=400)
        system = Scope.get_or_404(self.scope.systems(System.objects.select_related('lab', 'layout_item')), pk=system_id)
        return Response(_system_row(system))


class SystemDetailView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'PATCH': ADMIN_ASSISTANT}

    def _get(self, pk):
        return Scope.get_or_404(self.scope.systems(System.objects.select_related('layout_item', 'lab', 'updated_by')), pk=pk)

    def get(self, request, pk):
        return Response(SystemSerializer(self._get(pk)).data)

    def patch(self, request, pk):
        system = self._get(pk)
        new_status = request.data.get('status')
        if new_status and new_status not in dict(System.STATUS_CHOICES):
            return Response({'detail': 'Invalid status.'}, status=400)
        if new_status:
            system.status = new_status
        system.updated_at = timezone.now()
        system.updated_by = request.user
        system.save(update_fields=['status', 'updated_at', 'updated_by_id'])
        return Response(SystemSerializer(system).data)


def _labs_qs(scope):
    return (
        scope.labs(Lab.objects.select_related('layout_item', 'layout_item__parent', 'layout_item__parent__parent'))
        .prefetch_related('assignments__user')
        .annotate(systems_count=Count('system', distinct=True))
        .order_by('lab_name')
    )


class LabListView(ScopedAPIView):
    roles = WORKING_ROLES

    def get(self, request):
        data = LabSerializer(_labs_qs(self.scope), many=True, context={'scope': self.scope}).data
        return Response({'count': len(data), 'results': data})


class LabDetailView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'PATCH': ADMIN_ONLY}

    def get(self, request, pk):
        lab = Scope.get_or_404(_labs_qs(self.scope), pk=pk)
        return Response(LabSerializer(lab, context={'scope': self.scope}).data)

    def patch(self, request, pk):
        lab = Scope.get_or_404(Lab.objects.all(), pk=pk)
        ser = LabUpdateSerializer(lab, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        ser.save()
        return Response(LabSerializer(Scope.get_or_404(_labs_qs(self.scope), pk=pk), context={'scope': self.scope}).data)


# ─── Faults & resource requests ──────────────────────────────────────────────

FAULT_TRANSITIONS = {
    'unaddressed': {'in-progress', 'scheduled', 'resolved', 'ignored'},
    'in-progress': {'scheduled', 'resolved', 'ignored'},
    'scheduled': {'in-progress', 'resolved', 'ignored'},
    'resolved': {'in-progress', 'unaddressed'},
    'ignored': {'unaddressed', 'in-progress'},
}

RESOURCE_TRANSITIONS = {
    'Pending': {'Fulfilled', 'Denied'},
    'Fulfilled': {'Pending', 'Denied'},
    'Denied': {'Pending'},
}

EQUIPMENT_TRANSITIONS = {
    'Pending': {'Submitted', 'Rejected'},
    'Submitted': {'Approved', 'Rejected', 'Pending'},
    'Approved': {'Issued', 'Submitted', 'Rejected'},
    'Rejected': {'Pending'},
    'Issued': {'Approved'},
}


def _resource_url(res):
    """Where everyone involved can see it: an assistant's own request, or an incharge's issue."""
    if res.forwarded_at and res.forwarded_by_id == res.requested_by_id:
        return f'/app/requests?tab=lab&highlight={res.resource_id}'
    return f'/app/issues?tab=needs&highlight={res.resource_id}'


def _filter_work(request, qs, *, time_field, search_fields, status_iexact=False):
    """Shared list filters for faults and resource requests."""
    q = request.GET.get('search', '').strip()
    s = request.GET.get('status', '').strip()
    t = request.GET.get('time', '').strip()
    if q:
        cond = Q()
        for f in search_fields:
            cond |= Q(**{f'{f}__icontains': q})
        qs = qs.filter(cond)
    if s == 'open':
        qs = qs.filter(status__in=OPEN_FAULT_STATUSES if not status_iexact else ('Pending',))
    elif s and s != 'all':
        qs = qs.filter(**{'status__iexact' if status_iexact else 'status': s})
    if t and t != 'all':
        now = timezone.now()
        if t == 'today':
            qs = qs.filter(**{f'{time_field}__date': now.date()})
        elif t == 'week':
            qs = qs.filter(**{f'{time_field}__gte': now - timezone.timedelta(days=7)})
        elif t == 'month':
            qs = qs.filter(**{f'{time_field}__gte': now - timezone.timedelta(days=30)})
    for param, lookup in (('start', 'gte'), ('end', 'lte')):
        day = _parse_date(request.GET.get(param))
        if day is not None:
            qs = qs.filter(**{f'{time_field}__date__{lookup}': day})
    lab_id = _int_or_none(request.GET.get('lab_id'))
    if lab_id is not None:
        qs = qs.filter(system_name__lab_id=lab_id)
    item_id = _int_or_none(request.GET.get('item_id'))
    if item_id is not None:
        qs = qs.filter(system_name__layout_item_id=item_id)
    return qs


def _scoped_system_field(ser, scope):
    """A system outside my labs is rejected as 'does not exist' (no existence oracle)."""
    ser.fields['system_id'].queryset = scope.systems()


class FaultListView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'POST': LAB_STAFF}

    def get(self, request):
        qs = self.scope.faults(
            FaultReport.objects.select_related('system_name', 'system_name__lab', 'reported_by', 'resolved_by', 'feedback__staff')
        )
        qs = _filter_work(request, qs, time_field='reported_at', search_fields=(
            'system_name__host_name', 'system_name__lab__lab_name', 'fault_type', 'description'))
        if request.GET.get('mine') in ('1', 'true'):
            qs = qs.filter(reported_by=request.user)
        sort = request.GET.get('sort', 'newest')
        order = {'oldest': ('reported_at',), 'risk': ('-risk_factor', 'reported_at')}.get(sort, ('-reported_at',))
        qs = qs.order_by(*order)
        return _paginate(request, qs, lambda page: FaultReportSerializer(page, many=True, context={
            'lab_assistants': lab_assistant_names({f.system_name.lab_id for f in page}),
        }).data)

    def post(self, request):
        ser = FaultReportCreateSerializer(data=request.data, context={'request': request})
        _scoped_system_field(ser, self.scope)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        if request.user.role == INCHARGE:
            # Incharges report; assistants (who handle the fault) set the risk.
            ser.validated_data.pop('risk_factor', None)
        with transaction.atomic():
            fault = ser.save()
            lab = fault.system_name.lab
            create_notifications(
                recipient_ids=set(lab_assistant_ids_for_lab(fault.system_name.lab_id)) | {request.user.id},
                message=(
                    f"{request.user.username} reported a {fault.fault_type} fault on "
                    f"{fault.system_name.host_name} ({lab.lab_name if lab else 'Unknown Lab'}). Risk level: {fault.risk_factor}/5."
                ),
                related_to='fault_report', related_id=fault.fault_id,
                target_url=f'/app/issues?highlight={fault.fault_id}', created_by_id=request.user.id,
            )
        return Response(FaultReportSerializer(fault).data, status=201)


class FaultDetailView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'PATCH': LAB_STAFF, 'DELETE': frozenset({ADMIN, INCHARGE})}

    def _get(self, pk):
        return Scope.get_or_404(
            self.scope.faults(FaultReport.objects.select_related('system_name', 'system_name__lab', 'reported_by', 'resolved_by', 'feedback__staff')),
            pk=pk,
        )

    def get(self, request, pk):
        return Response(FaultReportSerializer(self._get(pk)).data)

    def patch(self, request, pk):
        fault = self._get(pk)
        user = request.user

        if user.role == INCHARGE:
            # Reporter edits own description/type; status belongs to the assistant.
            if fault.status == 'resolved':
                return Response({'detail': 'Resolved faults cannot be edited by the reporter.'}, status=400)
            update_fields = []
            if 'description' in request.data:
                desc = request.data['description']
                if not isinstance(desc, str) or len(desc.strip()) < 10:
                    return Response({'description': 'Describe the problem in at least 10 characters.'}, status=400)
                fault.description = desc.strip()
                update_fields.append('description')
            if 'fault_type' in request.data:
                if request.data['fault_type'] not in dict(FaultReport.FAULT_CHOICES):
                    return Response({'fault_type': 'Invalid fault type.'}, status=400)
                fault.fault_type = request.data['fault_type']
                update_fields.append('fault_type')
            if update_fields:
                fault.save(update_fields=update_fields)
            return Response(FaultReportSerializer(self._get(pk)).data)

        # Lab Assistant: status/risk of faults in labs they currently hold.
        if not self.scope.has_lab(fault.system_name.lab_id):
            return Response({'detail': 'Only the assistant of this lab can update its status.'}, status=403)
        old_status = fault.status
        ser = FaultStatusUpdateSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        new_status = ser.validated_data['status']
        if new_status != old_status and new_status not in FAULT_TRANSITIONS.get(old_status, set()):
            return Response({'detail': f'Cannot move a fault from {old_status} to {new_status}.'}, status=400)
        fault.status = new_status
        update_fields = ['status']
        if 'risk_factor' in request.data:
            rf = _int_or_none(request.data['risk_factor'])
            if rf is None or not 1 <= rf <= 5:
                return Response({'risk_factor': 'risk_factor must be an integer 1-5.'}, status=400)
            fault.risk_factor = rf
            update_fields.append('risk_factor')
        if new_status == 'resolved':
            fault.resolution_summary = ser.validated_data.get('resolution_summary', '') or fault.resolution_summary
            fault.resolved_by = user
            fault.resolved_at = timezone.now()
            update_fields += ['resolution_summary', 'resolved_by', 'resolved_at']
        elif old_status == 'resolved':
            # Leaving the terminal state clears stale resolver metadata.
            fault.resolution_summary = ''
            fault.resolved_by = None
            fault.resolved_at = None
            update_fields += ['resolution_summary', 'resolved_by', 'resolved_at']
        fault.save(update_fields=update_fields)

        if old_status != new_status:
            lab = fault.system_name.lab
            create_notifications(
                recipient_ids=set(lab_assistant_ids_for_lab(fault.system_name.lab_id)) | {fault.reported_by_id},
                message=(
                    f"{user.username} updated fault #{fault.fault_id} on {fault.system_name.host_name} "
                    f"({lab.lab_name if lab else 'Unknown Lab'}) to '{new_status.replace('-', ' ').title()}'."
                ),
                related_to='fault_status_update', related_id=fault.fault_id,
                target_url=f'/app/issues?highlight={fault.fault_id}', created_by_id=user.id,
            )
        return Response(FaultReportSerializer(self._get(pk)).data)

    def delete(self, request, pk):
        fault = self._get(pk)   # Incharge scope = own reports only
        if request.user.role == INCHARGE and fault.status == 'resolved':
            return Response({'detail': 'A resolved fault is part of the lab history and cannot be deleted.'}, status=400)
        fault.delete()
        return Response(status=204)


class ResourceListView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'POST': LAB_STAFF}

    def get(self, request):
        qs = self.scope.resources(
            ResourceRequest.objects.select_related('system_name', 'system_name__lab', 'requested_by', 'provided_by', 'forwarded_by')
        )
        qs = _filter_work(request, qs, time_field='requested_at', status_iexact=True, search_fields=(
            'system_name__host_name', 'system_name__lab__lab_name', 'resource_name', 'description'))
        if request.GET.get('mine') in ('1', 'true'):
            qs = qs.filter(requested_by=request.user)
        queue = request.GET.get('queue')
        if queue == 'admin':      # decided by administrators
            qs = qs.filter(forwarded_at__isnull=False)
        elif queue == 'issues':   # raised to the assistant, including those passed on since
            qs = qs.exclude(forwarded_by=F('requested_by'))
        qs = qs.order_by('requested_at' if request.GET.get('sort') == 'oldest' else '-requested_at')
        return _paginate(request, qs, lambda page: ResourceRequestSerializer(page, many=True).data)

    def post(self, request):
        ser = ResourceCreateSerializer(data=request.data, context={'request': request})
        _scoped_system_field(ser, self.scope)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        with transaction.atomic():
            res = ser.save()
            lab = res.system_name.lab
            if request.user.role == ASSISTANT:
                # The assistant is the one who supplies things: their own request is for the admins.
                res.forwarded_at, res.forwarded_by = res.requested_at, request.user
                res.save(update_fields=['forwarded_at', 'forwarded_by'])
                handlers = admin_user_ids()
            else:
                # A lab nobody assists has only the administrators to ask.
                handlers = lab_assistant_ids_for_lab(res.system_name.lab_id) or admin_user_ids()
            create_notifications(
                recipient_ids=set(handlers) | {request.user.id},
                message=(
                    f"{request.user.username} requested '{res.resource_name}' (qty: {res.quantity}) "
                    f"for {res.system_name.host_name} ({lab.lab_name if lab else 'Unknown Lab'})."
                ),
                related_to='resource_request', related_id=res.resource_id,
                target_url=_resource_url(res), created_by_id=request.user.id,
            )
        return Response(ResourceRequestSerializer(res).data, status=201)


class ResourceDetailView(ScopedAPIView):
    role_policy = {'GET': WORKING_ROLES, 'PATCH': WORKING_ROLES, 'DELETE': frozenset({ADMIN, INCHARGE})}

    def _get(self, pk):
        return Scope.get_or_404(
            self.scope.resources(ResourceRequest.objects.select_related('system_name', 'system_name__lab', 'requested_by', 'provided_by', 'forwarded_by')),
            pk=pk,
        )

    def get(self, request, pk):
        return Response(ResourceRequestSerializer(self._get(pk)).data)

    def patch(self, request, pk):
        resource = self._get(pk)
        user = request.user

        if user.role == INCHARGE:
            if resource.status in ('Fulfilled', 'Denied'):
                return Response({'detail': 'Completed requests cannot be edited by the requester.'}, status=400)
            update_fields = []
            for field in ('description', 'resource_name'):
                if field in request.data:
                    value = request.data[field]
                    if not isinstance(value, str) or not value.strip():
                        return Response({field: 'Must be a non-empty string.'}, status=400)
                    setattr(resource, field, value)
                    update_fields.append(field)
            if 'quantity' in request.data:
                qty = _int_or_none(request.data['quantity'])
                if qty is None or not 1 <= qty <= 100000:
                    return Response({'quantity': 'Enter a quantity from 1 to 100000.'}, status=400)
                resource.quantity = qty
                update_fields.append('quantity')
            if 'cost' in request.data:
                ser = ResourceCreateSerializer(resource, data={'cost': request.data['cost']}, partial=True)
                if not ser.is_valid():
                    return Response(ser.errors, status=400)
                resource.cost = ser.validated_data['cost']
                update_fields.append('cost')
            if update_fields:
                resource.save(update_fields=update_fields)
            return Response(ResourceRequestSerializer(self._get(pk)).data)

        # Admin decides; Assistant fulfils/denies in labs they currently hold.
        if user.role == ASSISTANT and not self.scope.has_lab(resource.system_name.lab_id):
            return Response({'detail': 'Only the assistant of this lab can update this request.'}, status=403)
        if user.role == ASSISTANT and resource.forwarded_at:
            return Response({'detail': 'This request is with the administrators.'}, status=403)
        old_status = resource.status
        ser = ResourceStatusUpdateSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        new_status = ser.validated_data['status']
        if new_status != old_status and new_status not in RESOURCE_TRANSITIONS.get(old_status, set()):
            return Response({'detail': f'Cannot move a resource request from {old_status} to {new_status}.'}, status=400)
        resource.status = new_status
        update_fields = ['status']
        for field in ('cost', 'quantity'):
            if field in ser.validated_data:
                setattr(resource, field, ser.validated_data[field] or 0)   # a cost left empty is 0
                update_fields.append(field)
        if new_status == 'Fulfilled':
            resource.provision_summary = ser.validated_data.get('provision_summary', '') or resource.provision_summary
            resource.provided_by = user
            resource.provided_at = timezone.now()
            update_fields += ['provision_summary', 'provided_by', 'provided_at']
        elif old_status == 'Fulfilled':
            resource.provision_summary = ''
            resource.provided_by = None
            resource.provided_at = None
            update_fields += ['provision_summary', 'provided_by', 'provided_at']
        resource.save(update_fields=update_fields)

        if old_status != new_status:
            lab = resource.system_name.lab
            recipients = set(lab_assistant_ids_for_lab(resource.system_name.lab_id)) | {resource.requested_by_id}
            if user.role == ASSISTANT:
                recipients |= set(admin_user_ids())  # admins validate assistant decisions
            create_notifications(
                recipient_ids=recipients,
                message=(
                    f"{user.username} marked resource request #{resource.resource_id} "
                    f"('{resource.resource_name}' for {resource.system_name.host_name}, "
                    f"{lab.lab_name if lab else 'Unknown Lab'}) as '{new_status}'."
                ),
                related_to='resource_status_update', related_id=resource.resource_id,
                target_url=_resource_url(resource), created_by_id=user.id,
            )
        return Response(ResourceRequestSerializer(self._get(pk)).data)

    def delete(self, request, pk):
        resource = self._get(pk)   # Incharge scope = own requests only
        if request.user.role == INCHARGE and resource.status != 'Pending':
            return Response({'detail': 'Only a pending request can be withdrawn.'}, status=400)
        resource.delete()
        return Response(status=204)


class ResourceForwardView(ScopedAPIView):
    """The lab's assistant cannot supply it: pass the decision to the administrators."""
    role_policy = {'POST': ASSISTANT_ONLY}

    def post(self, request, pk):
        ser = ResourceForwardSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        with transaction.atomic():
            res = Scope.get_or_404(
                self.scope.resources(ResourceRequest.objects.select_related('system_name__lab', 'requested_by')), pk=pk)
            if not self.scope.has_lab(res.system_name.lab_id):
                return Response({'detail': 'Only the assistant of this lab can forward this request.'}, status=403)
            if res.status != 'Pending' or res.forwarded_at:
                return Response({'detail': 'Only a pending request that is still with you can be forwarded.'}, status=400)
            res.forwarded_at = timezone.now()
            res.forwarded_by = request.user
            res.forward_note = ser.validated_data['note']
            res.save(update_fields=['forwarded_at', 'forwarded_by', 'forward_note'])
            lab = res.system_name.lab
            message = (
                f"{request.user.username} forwarded the request for '{res.resource_name}' (qty: {res.quantity}) "
                f"for {res.system_name.host_name} ({lab.lab_name if lab else 'Unknown Lab'}) to the administrators."
            )
            shared = dict(message=message, related_to='resource_status_update', related_id=res.resource_id,
                          created_by_id=request.user.id)
            create_notifications(recipient_ids=admin_user_ids(),
                                 target_url=f'/app/requests?tab=lab&highlight={res.resource_id}', **shared)
            create_notifications(recipient_ids={res.requested_by_id}, target_url=_resource_url(res), **shared)
        return Response(ResourceRequestSerializer(res).data)


# ─── Equipment for staff ─────────────────────────────────────────────────────

def _equipment_qs():
    return EquipmentRequest.objects.select_related('requested_by', 'updated_by')


class EquipmentListView(ScopedAPIView):
    """Lab staff ask for a laptop, desktop or component for their own official use."""
    role_policy = {'GET': WORKING_ROLES, 'POST': LAB_STAFF}

    def get(self, request):
        qs = self.scope.equipment(_equipment_qs())
        q = request.GET.get('search', '').strip()
        if q:
            cond = Q()
            for f in ('requested_by__username', 'category', 'item_name', 'reason', 'job_domain', 'configuration', 'brand'):
                cond |= Q(**{f'{f}__icontains': q})
            qs = qs.filter(cond)
        # Per-status counts ignore the status filter, so the tabs always show all of them.
        counts = dict.fromkeys(dict(EquipmentRequest.STATUS_CHOICES), 0)
        counts.update(qs.order_by().values_list('status').annotate(n=Count('id')))
        wanted = request.GET.get('status', '').strip()
        if wanted and wanted != 'all':
            qs = qs.filter(status=wanted)
        order = ('requested_at', 'id') if request.GET.get('sort') == 'oldest' else ('-requested_at', '-id')
        response = _paginate(request, qs.order_by(*order), lambda page: EquipmentRequestSerializer(
            page, many=True, context={'user_labs': user_lab_names({e.requested_by_id for e in page})}).data)
        response.data['counts'] = counts
        return response

    def post(self, request):
        ser = EquipmentInputSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        with transaction.atomic():
            eq = ser.save(requested_by=request.user)
            create_notifications(
                recipient_ids=admin_user_ids(),
                message=f"{request.user.username} requested equipment for official use: {eq.title} (qty: {eq.quantity}).",
                related_to='equipment_request', related_id=eq.id,
                target_url=f'/app/requests?tab=equipment&highlight={eq.id}', created_by_id=request.user.id,
            )
        return Response(EquipmentRequestSerializer(eq).data, status=201)


class EquipmentDetailView(ScopedAPIView):
    """The requester may change or withdraw a request until an administrator acts on it."""
    role_policy = {'GET': WORKING_ROLES, 'PATCH': LAB_STAFF, 'DELETE': WORKING_ROLES}

    def _get(self, pk):
        return Scope.get_or_404(self.scope.equipment(_equipment_qs()), pk=pk)

    def get(self, request, pk):
        return Response(EquipmentRequestSerializer(self._get(pk)).data)

    def patch(self, request, pk):
        eq = self._get(pk)
        if eq.status != 'Pending':
            return Response({'detail': 'Only a pending request can be changed.'}, status=400)
        ser = EquipmentInputSerializer(eq, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        # Conditional on status, so it cannot change a list the admin has just submitted.
        if ser.validated_data and not EquipmentRequest.objects.filter(pk=pk, status='Pending').update(**ser.validated_data):
            return Response({'detail': 'Only a pending request can be changed.'}, status=400)
        return Response(EquipmentRequestSerializer(self._get(pk)).data)

    def delete(self, request, pk):
        eq = self._get(pk)
        rows = EquipmentRequest.objects.filter(pk=eq.pk)
        if not self.scope.is_admin:
            rows = rows.filter(status='Pending')
        if not rows.delete()[0]:
            return Response({'detail': 'Only a pending request can be withdrawn.'}, status=400)
        return Response(status=204)


class EquipmentStatusView(ScopedAPIView):
    """Move one or many requests to a status and tell each requester. All or nothing."""
    role_policy = {'POST': ADMIN_ONLY}

    def post(self, request):
        ser = EquipmentStatusSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        ids, new_status, note = set(ser.validated_data['ids']), ser.validated_data['status'], ser.validated_data['note']
        label = dict(EquipmentRequest.STATUS_CHOICES)[new_status]
        with transaction.atomic():
            rows = list(EquipmentRequest.objects.select_for_update().filter(id__in=ids))
            if len(rows) != len(ids):
                return Response({'detail': 'Some of these requests no longer exist. Reload the list.'}, status=400)
            stuck = [e for e in rows if new_status not in EQUIPMENT_TRANSITIONS[e.status]]
            if stuck:
                names = ', '.join(f'#{e.id} ({e.get_status_display()})' for e in stuck[:5])
                return Response({'detail': f"Cannot be moved to '{label}': {names}."}, status=400)
            EquipmentRequest.objects.filter(id__in=ids).update(
                status=new_status, admin_note=note, updated_by=request.user, status_changed_at=timezone.now())
            for pk, cost in ser.validated_data['costs'].items():
                EquipmentRequest.objects.filter(pk=pk).update(cost=cost)
            for eq in rows:
                create_notifications(
                    recipient_ids={eq.requested_by_id},
                    message=f"Your equipment request '{eq.title}' is now '{label}'." + (f' Note: {note}' if note else ''),
                    related_to='equipment_status_update', related_id=eq.id,
                    target_url=f'/app/requests?tab=equipment&highlight={eq.id}', created_by_id=request.user.id,
                )
        return Response({'updated': len(rows)})


# ─── Reports ─────────────────────────────────────────────────────────────────

def _report_lab_ids(scope, params):
    """Lab ids a report covers. None = whole estate (admin, unfiltered).

    Raises Http404 when an assistant asks for a lab that isn't theirs.
    """
    from django.http import Http404

    lab_id = _int_or_none(params.get('lab_id'))
    if not scope.is_admin:
        if lab_id is not None:
            if not scope.has_lab(lab_id):
                raise Http404
            return [lab_id]
        return list(scope.lab_ids)
    if lab_id is not None:
        return [lab_id]
    for key, lookup in (('room_id', 'layout_item_id'), ('floor_id', 'layout_item__parent_id'),
                        ('building_id', 'layout_item__parent__parent_id')):
        value = _int_or_none(params.get(key))
        if value is not None:
            return list(Lab.objects.filter(**{lookup: value}).values_list('id', flat=True))
    return None


def _parse_range(query_params):
    """Return (start_date, end_date) date objects from ?start=&end= (YYYY-MM-DD)."""
    from datetime import datetime

    def _d(v):
        try:
            return datetime.strptime((v or '').strip(), '%Y-%m-%d').date()
        except ValueError:
            return None

    return _d(query_params.get('start')), _d(query_params.get('end'))


class ReportsView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from .services.metrics import get_report_metrics

        return Response(get_report_metrics(
            lab_ids=_report_lab_ids(self.scope, request.GET),
            start_date=request.GET.get('start_date', '').strip() or None,
            end_date=request.GET.get('end_date', '').strip() or None,
        ))


class ReportsDetailView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from datetime import datetime as _dt

        lab_ids = _report_lab_ids(self.scope, request.GET)
        start_date = end_date = None
        try:
            if request.GET.get('start_date', '').strip():
                start_date = _dt.strptime(request.GET['start_date'].strip(), '%Y-%m-%d').date()
            if request.GET.get('end_date', '').strip():
                end_date = _dt.strptime(request.GET['end_date'].strip(), '%Y-%m-%d').date()
        except ValueError:
            pass

        loc = ('lab', 'lab__layout_item', 'lab__layout_item__parent', 'lab__layout_item__parent__parent')
        systems_qs = System.objects.select_related(*loc).order_by('lab__lab_name', 'host_name', 'id')
        faults_qs = FaultReport.objects.select_related(
            'system_name', *[f'system_name__{x}' for x in loc], 'reported_by', 'resolved_by').order_by('-reported_at')
        resources_qs = ResourceRequest.objects.select_related(
            'system_name', *[f'system_name__{x}' for x in loc], 'requested_by', 'provided_by').order_by('-requested_at')
        if lab_ids is not None:
            systems_qs = systems_qs.filter(lab_id__in=lab_ids)
            faults_qs = faults_qs.filter(system_name__lab_id__in=lab_ids)
            resources_qs = resources_qs.filter(system_name__lab_id__in=lab_ids)
        if start_date:
            faults_qs = faults_qs.filter(reported_at__date__gte=start_date)
            resources_qs = resources_qs.filter(requested_at__date__gte=start_date)
        if end_date:
            faults_qs = faults_qs.filter(reported_at__date__lte=end_date)
            resources_qs = resources_qs.filter(requested_at__date__lte=end_date)

        # Bound the payload (AUD-DOS-004): ?limit= clamps every list, max 1000.
        limit = max(1, min(_int_or_none(request.GET.get('limit', '1000')) or 1000, 1000))

        def _location(lab):
            room = getattr(lab, 'layout_item', None)
            floor = getattr(room, 'parent', None) if room else None
            building = getattr(floor, 'parent', None) if floor else None
            return (room.name if room else '', floor.name if floor else '', building.name if building else '')

        systems = []
        for s in systems_qs[:limit]:
            room_name, floor_name, building_name = _location(s.lab)
            systems.append({
                'id': s.id, 'host_name': s.host_name or (s.layout_item.name if s.layout_item else f'System-{s.id}'),
                'status': s.status, 'lab_name': s.lab.lab_name if s.lab else '', 'room_name': room_name,
                'floor_name': floor_name, 'building_name': building_name,
                'updated_at': s.updated_at.isoformat() if s.updated_at else '',
            })
        faults = []
        for f in faults_qs[:limit]:
            lab = f.system_name.lab
            room_name, floor_name, building_name = _location(lab)
            faults.append({
                'fault_id': f.fault_id, 'reported_at': f.reported_at.isoformat(), 'status': f.status,
                'fault_type': f.fault_type, 'risk_factor': f.risk_factor, 'system_name': f.system_name.host_name or '',
                'lab_name': lab.lab_name if lab else '', 'room_name': room_name, 'floor_name': floor_name,
                'building_name': building_name, 'reported_by': f.reported_by.username, 'description': f.description,
                'resolution_summary': f.resolution_summary or '',
                'resolved_at': f.resolved_at.isoformat() if f.resolved_at else '',
                'resolved_by': f.resolved_by.username if f.resolved_by else '',
            })
        resources = []
        for r in resources_qs[:limit]:
            lab = r.system_name.lab
            room_name, floor_name, building_name = _location(lab)
            resources.append({
                'resource_id': r.resource_id, 'requested_at': r.requested_at.isoformat(), 'status': r.status,
                'resource_name': r.resource_name, 'system_name': r.system_name.host_name or '',
                'lab_name': lab.lab_name if lab else '', 'room_name': room_name, 'floor_name': floor_name,
                'building_name': building_name, 'requested_by': r.requested_by.username, 'description': r.description,
                'provision_summary': r.provision_summary or '',
                'provided_at': r.provided_at.isoformat() if r.provided_at else '',
                'provided_by': r.provided_by.username if r.provided_by else '',
            })
        # Say when a list was cut, so the PDF can tell the reader instead of silently stopping.
        totals = {'systems': systems_qs.count() if len(systems) == limit else len(systems),
                  'faults': faults_qs.count() if len(faults) == limit else len(faults),
                  'resources': resources_qs.count() if len(resources) == limit else len(resources)}
        return Response({'generated_at': timezone.now().isoformat(), 'systems': systems, 'faults': faults,
                         'resources': resources, 'limit': limit, 'totals': totals})


class AdminStaffActivityView(ScopedAPIView):
    """Per-user activity summary for Lab Incharge / Lab Assistant over ?start=&end=."""
    roles = ADMIN_ONLY

    def get(self, request):
        start, end = _parse_range(request.GET)
        staff = User.objects.filter(role__in=LAB_STAFF).order_by('username')
        fault_reported = FaultReport.objects.all()
        fault_resolved = FaultReport.objects.filter(status='resolved')
        resources = ResourceRequest.objects.all()
        if start:
            fault_reported = fault_reported.filter(reported_at__date__gte=start)
            fault_resolved = fault_resolved.filter(resolved_at__date__gte=start)
            resources = resources.filter(requested_at__date__gte=start)
        if end:
            fault_reported = fault_reported.filter(reported_at__date__lte=end)
            fault_resolved = fault_resolved.filter(resolved_at__date__lte=end)
            resources = resources.filter(requested_at__date__lte=end)
        reported_by = dict(fault_reported.values('reported_by').annotate(n=Count('fault_id')).values_list('reported_by', 'n'))
        resolved_by = dict(fault_resolved.values('resolved_by').annotate(n=Count('fault_id')).values_list('resolved_by', 'n'))
        requested_by = dict(resources.values('requested_by').annotate(n=Count('resource_id')).values_list('requested_by', 'n'))
        rows = [{
            'user_id': u.id, 'username': u.username, 'role': u.role,
            'faults_reported': reported_by.get(u.id, 0), 'faults_resolved': resolved_by.get(u.id, 0),
            'resources_requested': requested_by.get(u.id, 0),
        } for u in staff]
        return Response({'start': start.isoformat() if start else None, 'end': end.isoformat() if end else None, 'staff': rows})


class FaultFeedbackView(ScopedAPIView):
    """The reporting Lab Incharge rates a resolved fault's fix, optionally as a complaint.

    PUT creates or replaces the rating. It counts toward the resolving
    assistant's performance score (see services/performance.py).
    """
    roles = frozenset({INCHARGE})

    def _get(self, pk):
        return Scope.get_or_404(self.scope.faults(FaultReport.objects.select_related(
            'system_name', 'system_name__lab', 'reported_by', 'resolved_by', 'feedback__staff')), pk=pk)

    def put(self, request, pk):
        fault = self._get(pk)
        user = request.user
        if fault.reported_by_id != user.id:
            return Response({'detail': 'Only the person who reported this fault can rate its fix.'}, status=403)
        if fault.status != 'resolved' or not fault.resolved_by_id:
            return Response({'detail': 'Only resolved faults can be rated.'}, status=400)
        if fault.resolved_by_id == user.id:
            return Response({'detail': 'You cannot rate your own fix.'}, status=400)
        ser = ResolutionFeedbackSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        data = ser.validated_data
        previous = getattr(fault, 'feedback', None)
        changed = (previous is None or previous.rating != data['rating']
                   or previous.is_complaint != data['is_complaint'])
        ResolutionFeedback.objects.update_or_create(
            fault=fault,
            defaults={'staff': fault.resolved_by, 'rated_by': user, 'rating': data['rating'],
                      'comment': data['comment'], 'is_complaint': data['is_complaint']},
        )

        if changed:
            host = fault.system_name.host_name
            if data['is_complaint']:
                message = (f"{user.username} filed a complaint about the fix for fault #{fault.fault_id} on {host} "
                           f"({data['rating']}/5): {data['comment'][:200]}")
                recipients = set(admin_user_ids()) | {fault.resolved_by_id}
            else:
                message = f"{user.username} rated the fix for fault #{fault.fault_id} on {host} {data['rating']}/5."
                recipients = {fault.resolved_by_id}
            create_notifications(recipient_ids=recipients, message=message, related_to='fault_status_update',
                                 related_id=fault.fault_id, target_url=f'/app/issues?highlight={fault.fault_id}',
                                 created_by_id=user.id)
        return Response(FaultReportSerializer(self._get(pk)).data)


class MaintenancePlanListView(ScopedAPIView):
    """Scheduled maintenance checks. GET: plans in my labs (Admin: all). POST: Admin creates one."""
    role_policy = {'GET': WORKING_ROLES, 'POST': ADMIN_ONLY}

    def get(self, request):
        from .services.maintenance import plan_rows, plans_for_scope

        qs = plans_for_scope(self.scope)
        lab_id = request.GET.get('lab_id', '').strip()
        if lab_id.isdigit():
            qs = qs.filter(lab_id=int(lab_id))
        if request.GET.get('active') == '1':
            qs = qs.filter(is_active=True)
        return Response({'plans': plan_rows(qs)})

    def post(self, request):
        from .services.maintenance import plan_rows, plans_for_scope

        ser = MaintenancePlanInputSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        plan = ser.save(created_by=request.user)
        return Response(plan_rows(plans_for_scope(self.scope).filter(pk=plan.pk))[0], status=201)


class MaintenancePlanDetailView(ScopedAPIView):
    """Admin edits, pauses (is_active) or deletes a plan. Deleting also removes its logged checks."""
    roles = ADMIN_ONLY

    def patch(self, request, pk):
        from system_layout.models import MaintenancePlan

        from .services.maintenance import plan_rows, plans_for_scope

        plan = Scope.get_or_404(MaintenancePlan.objects.all(), pk=pk)
        ser = MaintenancePlanInputSerializer(plan, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        changes_windows = any(f in ser.validated_data and ser.validated_data[f] != getattr(plan, f)
                              for f in ('start_date', 'frequency_days'))
        if changes_windows and plan.visits.exists():
            return Response({'detail': 'Checks were already logged against this schedule. '
                                       'Pause this plan and create a new one to change its dates or frequency.'}, status=400)
        if 'is_active' in ser.validated_data:
            from .services.maintenance import record_pause
            record_pause(plan, ser.validated_data['is_active'])
            plan.save(update_fields=['pauses'])
        ser.save()
        return Response(plan_rows(plans_for_scope(self.scope).filter(pk=pk))[0])

    def delete(self, request, pk):
        from system_layout.models import MaintenancePlan

        Scope.get_or_404(MaintenancePlan.objects.all(), pk=pk).delete()
        return Response(status=204)


class MaintenanceCompleteView(ScopedAPIView):
    """The lab's assistant logs this window's check (today; no back-dating)."""
    roles = frozenset({ASSISTANT})

    def post(self, request, pk):
        from django.db import IntegrityError

        from system_layout.models import MaintenanceVisit

        from .services.maintenance import plan_rows, plans_for_scope, window_bounds, window_index

        plan = Scope.get_or_404(plans_for_scope(self.scope), pk=pk)
        if not plan.is_active:
            return Response({'detail': 'This check is paused.'}, status=400)
        today = timezone.localdate()
        k = window_index(plan, today)
        if k is None:
            return Response({'detail': f'This check starts on {plan.start_date:%d %b %Y}.'}, status=400)
        window_start, _ = window_bounds(plan, k)
        notes = request.data.get('notes', '')
        if not isinstance(notes, str) or len(notes) > 2000:
            return Response({'notes': 'Notes must be text, at most 2000 characters.'}, status=400)
        try:
            with transaction.atomic():
                MaintenanceVisit.objects.create(plan=plan, window_start=window_start, performed_by=request.user,
                                                performed_on=today, notes=notes.strip())
        except IntegrityError:
            return Response({'detail': 'This check is already done for the current period.'}, status=400)
        return Response(plan_rows(plans_for_scope(self.scope).filter(pk=pk))[0], status=201)


class StaffPerformanceView(ScopedAPIView):
    """Lab Assistant scorecard and ranking over ?start=&end= (default: last 30 days).

    Admin: every assistant. Assistant: only their own row, with their rank.
    """
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from datetime import timedelta

        from .services.performance import staff_performance

        start, end = _parse_range(request.GET)
        end = end or timezone.localdate()
        start = start or end - timedelta(days=29)
        if start > end:
            return Response({'detail': 'start must be on or before end.'}, status=400)
        data = staff_performance(start, end)
        if request.user.role == ASSISTANT:
            data['staff'] = [r for r in data['staff'] if r['user_id'] == request.user.id]
        return Response(data)


class AdminTaskSheetView(ScopedAPIView):
    """Faults and requests one staff member filed or handled in a date range. Assistants: their own only."""
    roles = ADMIN_ASSISTANT

    def get(self, request):
        user_id = request.GET.get('user_id', '').strip()
        if request.user.role == ASSISTANT and user_id != str(request.user.id):
            return Response({'detail': 'You can only download your own task sheet.'}, status=403)
        if not user_id.isdigit():
            return Response({'detail': 'user_id is required.'}, status=400)
        start, end = _parse_range(request.GET)
        if not (start and end):
            return Response({'detail': 'start and end (YYYY-MM-DD) are required.'}, status=400)
        target = Scope.get_or_404(User.objects.all(), pk=int(user_id))
        # Reported/requested by them in the range, or resolved/provided by them in the range.
        faults = (FaultReport.objects.filter(
            Q(reported_by=target, reported_at__date__gte=start, reported_at__date__lte=end)
            | Q(resolved_by=target, resolved_at__date__gte=start, resolved_at__date__lte=end))
            .select_related('system_name', 'system_name__lab').distinct().order_by('reported_at'))
        resources = (ResourceRequest.objects.filter(
            Q(requested_by=target, requested_at__date__gte=start, requested_at__date__lte=end)
            | Q(provided_by=target, provided_at__date__gte=start, provided_at__date__lte=end))
            .select_related('system_name', 'system_name__lab').distinct().order_by('requested_at'))

        def involvement(made_by_id, handled_by_id):
            parts = (['reported'] if made_by_id == target.id else []) + (['handled'] if handled_by_id == target.id else [])
            return ' & '.join(parts)

        fault_rows = [{
            'fault_id': f.fault_id, 'reported_at': f.reported_at.isoformat(), 'system_name': f.system_name.host_name or '',
            'lab_name': f.system_name.lab.lab_name if f.system_name.lab else '', 'fault_type': f.fault_type,
            'risk_factor': f.risk_factor, 'status': f.status, 'description': f.description,
            'involvement': involvement(f.reported_by_id, f.resolved_by_id),
        } for f in faults]
        resource_rows = [{
            'resource_id': r.resource_id, 'requested_at': r.requested_at.isoformat(), 'system_name': r.system_name.host_name or '',
            'lab_name': r.system_name.lab.lab_name if r.system_name.lab else '', 'resource_name': r.resource_name,
            'quantity': r.quantity, 'cost': float(r.cost), 'status': r.status,
            'description': r.description, 'involvement': involvement(r.requested_by_id, r.provided_by_id),
        } for r in resources]
        return Response({
            'user': {'id': target.id, 'username': target.username, 'role': target.role},
            'start': start.isoformat(), 'end': end.isoformat(), 'generated_at': timezone.now().isoformat(),
            'faults': fault_rows, 'resources': resource_rows,
            'totals': {'faults': len(fault_rows), 'resources': len(resource_rows)},
        })


class AdminBudgetSummaryView(ScopedAPIView):
    """Requests and their cost (unit cost × quantity) by the month they were made.

    Covers lab resources and equipment for staff. ``total_cost`` is spent
    (Fulfilled / Issued); ``expected_cost`` is what the open requests would
    add. Denied and rejected requests count as demand but cost nothing.
    """
    roles = ADMIN_ONLY

    def get(self, request):
        start, end = _parse_range(request.GET)
        months = {}
        for model, spent, refused in ((ResourceRequest, 'Fulfilled', 'Denied'), (EquipmentRequest, 'Issued', 'Rejected')):
            qs = model.objects.all()
            if start:
                qs = qs.filter(requested_at__date__gte=start)
            if end:
                qs = qs.filter(requested_at__date__lte=end)
            for at, user_id, quantity, cost, state in qs.values_list('requested_at', 'requested_by_id', 'quantity', 'cost', 'status'):
                at = timezone.localtime(at)
                m = months.setdefault((at.year, at.month), {
                    'month': at.strftime('%b %Y'), 'request_count': 0, 'equipment_count': 0,
                    'requesters': set(), 'expected_cost': 0, 'total_cost': 0})
                m['request_count'] += 1
                m['equipment_count'] += model is EquipmentRequest
                m['requesters'].add(user_id)
                if state == spent:
                    m['total_cost'] += cost * quantity
                elif state != refused:
                    m['expected_cost'] += cost * quantity
        rows = [{
            'month': m['month'], 'request_count': m['request_count'], 'equipment_count': m['equipment_count'],
            'distinct_requesters': len(m['requesters']),
            'expected_cost': float(m['expected_cost']), 'total_cost': float(m['total_cost']),
        } for _, m in sorted(months.items())]
        return Response({
            'start': start.isoformat() if start else None, 'end': end.isoformat() if end else None,
            'generated_at': timezone.now().isoformat(), 'months': rows,
            'grand_expected_cost': round(sum(m['expected_cost'] for m in rows), 2),
            'grand_total_cost': round(sum(m['total_cost'] for m in rows), 2),
        })


class MaintenanceSummaryView(ScopedAPIView):
    """Weekly/monthly maintenance summary.

    Admin: any ?user_id= / ?lab_id=. Assistant: own work by default, or one of
    their labs (?lab_id=), never another user's.
    """
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from django.db.models.functions import TruncMonth, TruncWeek

        user = request.user
        period = request.GET.get('period', 'monthly').strip().lower()
        if period not in ('weekly', 'monthly'):
            return Response({'detail': 'period must be weekly or monthly.'}, status=400)
        trunc = TruncWeek if period == 'weekly' else TruncMonth
        label_fmt = 'Week of %d %b %Y' if period == 'weekly' else '%b %Y'
        start, end = _parse_range(request.GET)
        lab_id = request.GET.get('lab_id', '').strip()
        user_id = request.GET.get('user_id', '').strip()
        if lab_id and not lab_id.isdigit():
            return Response({'detail': 'lab_id must be numeric.'}, status=400)
        if user_id and not user_id.isdigit():
            return Response({'detail': 'user_id must be numeric.'}, status=400)
        if user.role == ASSISTANT:
            if user_id and user_id != str(user.id):
                return Response({'detail': 'Assistants can only view their own summary.'}, status=403)
            if lab_id:
                Scope.get_or_404(self.scope.labs(), pk=int(lab_id))
            else:
                user_id = str(user.id)

        reported = FaultReport.objects.all()
        resolved = FaultReport.objects.filter(status='resolved', resolved_at__isnull=False)
        requested = ResourceRequest.objects.all()
        fulfilled = ResourceRequest.objects.filter(status='Fulfilled', provided_at__isnull=False)
        scope_info = {}
        if user_id:
            target = Scope.get_or_404(User.objects.all(), pk=int(user_id))
            reported = reported.filter(reported_by=target)
            resolved = resolved.filter(resolved_by=target)
            requested = requested.filter(requested_by=target)
            fulfilled = fulfilled.filter(provided_by=target)
            scope_info['user'] = {'id': target.id, 'username': target.username, 'role': target.role}
        if lab_id:
            lab = Scope.get_or_404(Lab.objects.all(), pk=int(lab_id))
            reported, resolved = reported.filter(system_name__lab=lab), resolved.filter(system_name__lab=lab)
            requested, fulfilled = requested.filter(system_name__lab=lab), fulfilled.filter(system_name__lab=lab)
            scope_info['lab'] = {'id': lab.id, 'name': lab.lab_name}
        if start:
            reported = reported.filter(reported_at__date__gte=start)
            resolved = resolved.filter(resolved_at__date__gte=start)
            requested = requested.filter(requested_at__date__gte=start)
            fulfilled = fulfilled.filter(provided_at__date__gte=start)
        if end:
            reported = reported.filter(reported_at__date__lte=end)
            resolved = resolved.filter(resolved_at__date__lte=end)
            requested = requested.filter(requested_at__date__lte=end)
            fulfilled = fulfilled.filter(provided_at__date__lte=end)

        def bucket(qs, field, id_field):
            return {
                row['p']: row['n']
                for row in qs.annotate(p=trunc(field)).values('p').annotate(n=Count(id_field))
                if row['p'] is not None
            }

        b_reported = bucket(reported, 'reported_at', 'fault_id')
        b_resolved = bucket(resolved, 'resolved_at', 'fault_id')
        b_requested = bucket(requested, 'requested_at', 'resource_id')
        b_fulfilled = bucket(fulfilled, 'provided_at', 'resource_id')
        keys = sorted(set(b_reported) | set(b_resolved) | set(b_requested) | set(b_fulfilled))
        rows = [{
            'period': k.strftime(label_fmt),
            'faults_reported': b_reported.get(k, 0), 'faults_resolved': b_resolved.get(k, 0),
            'resources_requested': b_requested.get(k, 0), 'resources_fulfilled': b_fulfilled.get(k, 0),
        } for k in keys]
        return Response({
            'period': period, 'start': start.isoformat() if start else None, 'end': end.isoformat() if end else None,
            'scope': scope_info, 'generated_at': timezone.now().isoformat(), 'rows': rows,
            'totals': {
                'faults_reported': sum(b_reported.values()), 'faults_resolved': sum(b_resolved.values()),
                'resources_requested': sum(b_requested.values()), 'resources_fulfilled': sum(b_fulfilled.values()),
            },
        })


class ReplacementCostReportView(ScopedAPIView):
    """Lab resource requests and staff equipment, by department (building), with costs.

    Every lab request counts, whoever raised it and whatever their role is now (filtering on the
    requester's current role made past spending vanish when someone's role changed).

    Equipment for staff belongs to no building and forms its own group. Totals
    count what was supplied; an open or refused request shows its approximate cost only.
    """
    roles = ADMIN_ONLY

    def get(self, request):
        start, end = _parse_range(request.GET)
        qs = (
            ResourceRequest.objects.all()
            .select_related('system_name', 'system_name__lab', 'system_name__lab__layout_item',
                            'system_name__lab__layout_item__parent', 'system_name__lab__layout_item__parent__parent',
                            'requested_by')
            .order_by('requested_at')
        )
        if start:
            qs = qs.filter(requested_at__date__gte=start)
        if end:
            qs = qs.filter(requested_at__date__lte=end)
        status_param = request.GET.get('status', '').strip()
        if status_param in ('Pending', 'Fulfilled', 'Denied'):
            qs = qs.filter(status=status_param)
        departments = {}

        def add(name, supplied, cost, item):
            d = departments.setdefault(name, {'department': name, 'items': [], 'subtotal': 0.0, 'items_without_cost': 0})
            line_total = float(cost * item['quantity'])
            d['items'].append({**item, 'unit_cost': float(cost), 'line_total': line_total, 'supplied': supplied})
            if supplied:
                d['subtotal'] = round(d['subtotal'] + line_total, 2)
            d['items_without_cost'] += not cost

        for r in qs:
            lab = r.system_name.lab
            room = getattr(lab, 'layout_item', None) if lab else None
            floor = getattr(room, 'parent', None) if room else None
            building = getattr(floor, 'parent', None) if floor else None
            dept = building.name if building else 'Unassigned'
            add(dept, r.status == 'Fulfilled', r.cost, {
                'resource_id': r.resource_id, 'requested_at': r.requested_at.isoformat(), 'resource_name': r.resource_name,
                'system_name': r.system_name.host_name or '', 'lab_name': lab.lab_name if lab else '',
                'requested_by': r.requested_by.username, 'quantity': r.quantity, 'status': r.status,
            })
        # 'status' holds the lab request states; equipment has its own, so it is listed only without that filter.
        equipment = EquipmentRequest.objects.select_related('requested_by').order_by('requested_at')
        if start:
            equipment = equipment.filter(requested_at__date__gte=start)
        if end:
            equipment = equipment.filter(requested_at__date__lte=end)
        for e in equipment if not status_param else ():
            add('Equipment for staff', e.status == 'Issued', e.cost, {
                'resource_id': e.id, 'requested_at': e.requested_at.isoformat(), 'resource_name': e.title,
                'system_name': '', 'lab_name': '', 'requested_by': e.requested_by.username, 'quantity': e.quantity,
                'status': e.get_status_display(),
            })
        return Response({
            'start': start.isoformat() if start else None, 'end': end.isoformat() if end else None,
            'generated_at': timezone.now().isoformat(),
            'departments': sorted(departments.values(), key=lambda d: d['department']),
            'grand_total': round(sum(d['subtotal'] for d in departments.values()), 2),
        })


class PcStatusOverviewView(ScopedAPIView):
    """Overall PC counts plus a per-lab breakdown."""
    roles = ADMIN_ONLY

    def get(self, request):
        by_status = dict(System.objects.values('status').annotate(n=Count('id')).values_list('status', 'n'))
        maintenance_ids = set(
            FaultReport.objects.filter(status__in=['in-progress', 'scheduled']).values_list('system_name_id', flat=True)
        )
        grouped = {}
        for row in System.objects.filter(lab__isnull=False).values('id', 'status', 'lab_id', 'lab__lab_name'):
            g = grouped.setdefault(row['lab_id'], {
                'lab_id': row['lab_id'], 'lab_name': row['lab__lab_name'],
                'total': 0, 'working': 0, 'inactive': 0, 'not_working': 0, 'under_maintenance': 0,
            })
            g['total'] += 1
            key = {'active': 'working', 'inactive': 'inactive', 'non-functional': 'not_working'}.get(row['status'])
            if key:
                g[key] += 1
            if row['id'] in maintenance_ids:
                g['under_maintenance'] += 1
        return Response({
            'generated_at': timezone.now().isoformat(), 'total': sum(by_status.values()),
            'working': by_status.get('active', 0), 'inactive': by_status.get('inactive', 0),
            'not_working': by_status.get('non-functional', 0), 'under_maintenance': len(maintenance_ids),
            'by_status': by_status, 'per_lab': sorted(grouped.values(), key=lambda g: g['lab_name']),
        })


# ─── Monitoring ──────────────────────────────────────────────────────────────

MONITORING_CACHE_KEY = 'monitoring_latest_v1'
MONITORING_CACHE_TTL = 30  # seconds


def _machine_rows(scope):
    """Compact per-machine state for the Machines page (offline first)."""
    systems = list(scope.systems(System.objects.select_related('lab', 'layout_item')).exclude(host_name__isnull=True).exclude(host_name=''))
    by_key = {s.host_name.strip().lower(): s for s in systems}
    enrolled = {c.hostname_key: c for c in AgentCredential.objects.all()}
    latest = (release.current() or {}).get('version')
    current = SystemCurrent.objects.select_related('latest_info')
    if not scope.is_admin:
        current = current.filter(hostname_key__in=list(by_key))
    rows = []
    for cur in current:
        info = cur.latest_info
        system = by_key.get(cur.hostname_key)
        gpu = info.gpu_stats if info and isinstance(info.gpu_stats, list) and info.gpu_stats else None
        rows.append({
            'hostname': cur.hostname,
            'state': cur.health_state,
            'last_seen': cur.last_seen_at.isoformat() if cur.last_seen_at else None,
            'lab_id': system.lab_id if system else None,
            'lab_name': system.lab.lab_name if system and system.lab_id else None,
            'item_id': system.layout_item_id if system else None,
            'system_id': system.id if system else None,
            # Same rule as remote.not_ready_reasons; the server checks again on use.
            'accepts_actions': bool(system and system.layout_item and system.layout_item.item_type == 'computer'
                                    and cur.hostname_key in enrolled and cur.health_state == SystemCurrent.STATE_ONLINE),
            'agent_state': release.state(enrolled.get(cur.hostname_key), latest),
            'system_status': system.status if system else None,
            'ip_address': info.ip_address if info else None,
            'cpu': info.cpu_usage if info else None,
            'ram': info.memory_usage_percent if info else None,
            'disk': info.disk_usage_percent if info else None,
            'gpu': gpu[0].get('gpu_load_percent') if gpu and isinstance(gpu[0], dict) else None,
            'uptime_today': info.today_uptime_seconds if info else None,
        })
    rank = {SystemCurrent.STATE_OFFLINE: 0, SystemCurrent.STATE_UNKNOWN: 1, SystemCurrent.STATE_ONLINE: 2}
    rows.sort(key=lambda r: (rank.get(r['state'], 1), r['lab_name'] or '~', r['hostname'].lower()))
    return rows


def _device_item(scope, item_id):
    """A device layout item in scope, or 404."""
    return Scope.get_or_404(
        scope.layout_items(LayoutItem.objects.select_related('system')).filter(item_type__in=SYSTEM_TYPES),
        pk=item_id,
    )


def _device_hostname(item):
    system = getattr(item, 'system', None)
    return ((system.host_name if system else item.name) or '').strip()


class MonitoringView(ScopedAPIView):
    """?item_id= -> latest snapshot for one machine. No item_id -> machine list."""
    roles = WORKING_ROLES

    def get(self, request):
        scope = self.scope
        item_id = _int_or_none(request.GET.get('item_id'))
        if item_id is not None:
            hostname = _device_hostname(_device_item(scope, item_id))
            if not hostname:
                return Response({'detail': 'No hostname found for this item.'}, status=404)
            current = SystemCurrent.objects.select_related('latest_info').filter(hostname_key=hostname.lower()).first()
            info = current.latest_info if current and current.latest_info_id else (
                SystemInfo.objects.filter(hostname__iexact=hostname).order_by('-timestamp', '-id').first()
            )
            if not info:
                return Response({'detail': 'No monitoring data for this host.'}, status=404)
            serializer = SystemInfoSummarySerializer if request.user.role == INCHARGE else SystemInfoSerializer
            data = serializer(info).data
            data['health_state'] = current.health_state if current else None
            agent = AgentCredential.objects.filter(hostname_key=hostname.lower()).first()
            data['agent_enrolled'] = agent is not None
            data['agent_version'] = agent.agent_version if agent else None
            data['agent_state'] = release.state(agent, (release.current() or {}).get('version'))
            data['can_run_actions'] = scope.can_run_actions
            data['activity_tracked'] = MonitoringConfig.get_config().track_activity
            return Response(data)

        if request.user.role not in ADMIN_ASSISTANT:
            return Response({'detail': 'Your role does not allow this action.'}, status=403)
        cache_key = MONITORING_CACHE_KEY if scope.is_admin else None
        if cache_key:
            cached = cache.get(cache_key)
            if cached is not None:
                return Response({**cached, 'can_run_actions': scope.can_run_actions})
        data = {'machines': _machine_rows(scope)}
        if cache_key:
            cache.set(cache_key, data, MONITORING_CACHE_TTL)
        return Response({**data, 'can_run_actions': scope.can_run_actions})


class MachineActivityView(ScopedAPIView):
    """Who was signed in on one machine (?kind=login), or which apps they ran (?kind=app)."""
    roles = ADMIN_ASSISTANT

    def get(self, request):
        item_id = _int_or_none(request.GET.get('item_id'))
        if item_id is None:
            return Response({'detail': 'item_id is required.'}, status=400)
        hostname = _device_hostname(_device_item(self.scope, item_id))
        kind = MachineActivity.APP if request.GET.get('kind') == MachineActivity.APP else MachineActivity.LOGIN
        qs = MachineActivity.objects.filter(hostname_key=hostname.lower(), kind=kind)
        search = request.GET.get('search', '').strip()
        if search:
            qs = qs.filter(Q(username__icontains=search) | Q(app_name__icontains=search))
        return _paginate(request, qs, lambda page: MachineActivitySerializer(page, many=True).data)


class RemoteActionView(ScopedAPIView):
    """GET: the action log. POST: run one action on some computers, or on a whole lab."""
    roles = ADMIN_ASSISTANT

    def get(self, request):
        qs = self.scope.remote_commands().select_related('system')
        item_id = _int_or_none(request.GET.get('item_id'))
        if item_id is not None:
            qs = qs.filter(hostname_key=_device_hostname(_device_item(self.scope, item_id)).lower())
        search = request.GET.get('search', '').strip()
        if search:
            qs = qs.filter(Q(hostname__icontains=search) | Q(requested_by_name__icontains=search))
        return _paginate(request, qs, lambda page: RemoteCommandSerializer(page, many=True).data)

    def post(self, request):
        if not self.scope.can_run_actions:
            return Response({'detail': 'Remote actions are switched off, or you have not been given permission to run them.'}, status=403)
        ser = RemoteActionInputSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        data = ser.validated_data
        if _rate_limit_exceeded(f'remote_action:{request.user.pk}', 20, 60):
            return Response({'detail': 'Too many actions. Try again in a minute.'}, status=429)
        in_scope = self.scope.systems(System.objects.filter(layout_item__item_type='computer', host_name__gt=''))
        if 'lab_id' in data:
            Scope.get_or_404(self.scope.labs(), pk=data['lab_id'])
            systems = list(in_scope.filter(lab_id=data['lab_id']))
        else:
            ids = set(data['system_ids'])
            systems = list(in_scope.filter(pk__in=ids))
            if len(systems) != len(ids):
                return Response({'detail': 'Not found.'}, status=404)
        reasons = remote.not_ready_reasons(systems)
        ready = [s for s in systems if s.id not in reasons]
        skipped = [{'hostname': s.host_name, 'reason': reasons[s.id]} for s in systems if s.id in reasons]
        if not ready:
            why = '; '.join(f"{s['hostname']}: {s['reason']}" for s in skipped[:5]) + (' …' if len(skipped) > 5 else '')
            return Response({'detail': f'None of these computers can take an action right now ({why}).', 'skipped': skipped}, status=400)
        commands = remote.queue(ready, data['action'], data['message'], request.user)
        logger.info('remote.action user=%s action=%s machines=%d batch=%s', request.user.username, data['action'], len(ready), commands[0].batch)
        return Response({'queued': len(ready), 'skipped': skipped}, status=status.HTTP_201_CREATED)


def _cancel_waiting_actions(reason, **filters):
    """Mark remote actions that have not reached a computer yet as failed, so they are never delivered."""
    from monitoring.models import RemoteCommand
    return RemoteCommand.objects.filter(status=RemoteCommand.PENDING, **filters).update(
        status=RemoteCommand.FAILED, finished_at=timezone.now(), detail=reason)


class AgentResetView(ScopedAPIView):
    """Forget a machine's token, so the installer can enrol it again (after a reinstall or a leak)."""
    roles = ADMIN_ONLY

    def post(self, request):
        hostname = _device_hostname(_device_item(self.scope, _int_or_none(request.data.get('item_id'))))
        deleted, _ = AgentCredential.objects.filter(hostname_key=hostname.lower()).delete()
        # Actions queued for the old agent must not reach whatever enrols next under this name.
        _cancel_waiting_actions(hostname_key=hostname.lower(), reason='Cancelled: the agent was reset.')
        logger.info('agent.reset hostname=%s by=%s', hostname, request.user.username)
        cache.delete(MONITORING_CACHE_KEY)
        return Response({'reset': bool(deleted)})


class MonitoringHistoryView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        item_id = _int_or_none(request.GET.get('item_id'))
        if item_id is None:
            return Response({'detail': 'item_id is required.'}, status=400)
        limit = max(10, min(_int_or_none(request.GET.get('limit', '72')) or 72, 500))
        item = _device_item(self.scope, item_id)
        hostname = _device_hostname(item)
        if not hostname:
            return Response({'detail': 'No hostname found for this item.'}, status=404)
        history = list(reversed(list(SystemInfo.objects.filter(hostname__iexact=hostname).order_by('-timestamp', '-id')[:limit])))
        return Response({'item_id': item.id, 'hostname': hostname, 'history': SystemInfoSerializer(history, many=True).data})


def _localise(snapshots):
    """Snapshot timestamps in local time, so days start at local midnight (they were UTC days)."""
    for s in snapshots:
        s['timestamp'] = timezone.localtime(s['timestamp'])
    return snapshots


class UptimeMonthlyView(ScopedAPIView):
    """Monthly uptime for one machine: average daily hours + each active day."""
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from collections import defaultdict
        from datetime import datetime, timedelta

        item_id = _int_or_none(request.GET.get('item_id'))
        if item_id is None:
            return Response({'detail': 'item_id is required.'}, status=400)
        months_limit = max(1, min(_int_or_none(request.GET.get('months', '6')) or 6, 12))
        item = _device_item(self.scope, item_id)
        hostname = _device_hostname(item)
        if not hostname:
            return Response({'detail': 'No hostname found for this item.'}, status=404)
        cutoff = timezone.now() - timedelta(days=months_limit * 31)
        snapshots = list(
            SystemInfo.objects.filter(hostname__iexact=hostname, timestamp__gte=cutoff, uptime_seconds__isnull=False)
            .order_by('timestamp').values('timestamp', 'boot_time', 'uptime_seconds')
        )
        _localise(snapshots)
        day_snapshots = defaultdict(list)
        for snap in snapshots:
            day_snapshots[snap['timestamp'].strftime('%Y-%m-%d')].append(snap)
        daily_uptime = {}
        for day_key, snaps in day_snapshots.items():
            sessions = defaultdict(list)
            boot_keys = _boot_keys(snaps)
            for s in snaps:
                sessions[boot_keys.get(s['boot_time'])].append(s['uptime_seconds'])
            day_start_epoch = datetime.strptime(day_key, '%Y-%m-%d').replace(tzinfo=snaps[0]['timestamp'].tzinfo).timestamp()
            total_seconds = 0.0
            for boot_time, uptime_list in sessions.items():
                if boot_time is not None and boot_time >= day_start_epoch:
                    total_seconds += max(uptime_list)
                else:
                    total_seconds += max(uptime_list) - min(uptime_list)
            hours = round(min(total_seconds, 86400) / 3600.0, 2)
            if hours > 0:
                daily_uptime[day_key] = hours
        month_data = defaultdict(list)
        for day_key, hours in sorted(daily_uptime.items()):
            month_data[day_key[:7]].append({'date': day_key, 'uptime_hours': hours})
        months_result = []
        for month_key in sorted(month_data):
            days = month_data[month_key]
            total_hours = round(sum(d['uptime_hours'] for d in days), 2)
            months_result.append({
                'month': month_key, 'month_label': datetime.strptime(month_key, '%Y-%m').strftime('%b %Y'),
                'avg_daily_hours': round(total_hours / len(days), 2), 'total_hours': total_hours,
                'active_days': len(days), 'days': days,
            })
        return Response({'item_id': item.id, 'hostname': hostname, 'months': months_result})


def _analytics_hostname(view, request):
    item_id = _int_or_none(request.GET.get('item_id'))
    if item_id is None:
        return None, Response({'detail': 'item_id is required.'}, status=400)
    hostname = _device_hostname(_device_item(view.scope, item_id))
    if not hostname:
        return None, Response({'detail': 'No hostname found for this item.'}, status=404)
    return hostname, None


class AnalyticsYearlyView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from collections import defaultdict
        from datetime import datetime, timedelta

        hostname, err = _analytics_hostname(self, request)
        if err:
            return err
        snapshots = list(
            SystemInfo.objects.filter(hostname__iexact=hostname, timestamp__gte=timezone.now() - timedelta(days=365 * 3))
            .order_by('-timestamp')[:50000].values('timestamp', 'boot_time')
        )
        _localise(snapshots)
        yearly = defaultdict(lambda: defaultdict(list))
        for snap in snapshots:
            yearly[snap['timestamp'].year][snap['timestamp'].strftime('%Y-%m-%d')].append(snap)
        results = []
        for year, days in sorted(yearly.items()):
            total = 0.0
            for day_key, snaps in days.items():
                day_start = datetime.strptime(day_key, '%Y-%m-%d').replace(tzinfo=snaps[0]['timestamp'].tzinfo).timestamp()
                total += _calculate_daily_uptime(snaps, day_start)
            hours = total / 3600.0
            results.append({'year': year, 'avg_daily_hours': round(hours / len(days), 2) if days else 0,
                            'active_days': len(days), 'total_hours': round(hours, 2)})
        return Response({'item_id': int(request.GET['item_id']), 'hostname': hostname, 'years': results})


class AnalyticsMonthlyView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from collections import defaultdict
        from datetime import datetime

        hostname, err = _analytics_hostname(self, request)
        if err:
            return err
        year = _int_or_none(request.GET.get('year', str(timezone.now().year)))
        if year is None or not 2000 <= year <= 2100:
            return Response({'detail': 'Invalid year'}, status=400)
        snapshots = list(SystemInfo.objects.filter(hostname__iexact=hostname, timestamp__year=year).values('timestamp', 'boot_time'))
        _localise(snapshots)
        monthly = defaultdict(lambda: defaultdict(list))
        for snap in snapshots:
            monthly[snap['timestamp'].month][snap['timestamp'].strftime('%Y-%m-%d')].append(snap)
        results = []
        for month in range(1, 13):
            days = monthly.get(month, {})
            total = 0.0
            for day_key, snaps in days.items():
                day_start = datetime.strptime(day_key, '%Y-%m-%d').replace(tzinfo=snaps[0]['timestamp'].tzinfo).timestamp()
                total += _calculate_daily_uptime(snaps, day_start)
            hours = total / 3600.0
            results.append({
                'month': month, 'month_label': datetime(year, month, 1).strftime('%B'),
                'avg_daily_hours': round(hours / len(days), 2) if days else 0,
                'active_days': len(days), 'total_hours': round(hours, 2),
            })
        return Response({'item_id': int(request.GET['item_id']), 'hostname': hostname, 'year': year, 'months': results})


class AnalyticsDailyView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        import calendar
        from collections import defaultdict
        from datetime import datetime

        hostname, err = _analytics_hostname(self, request)
        if err:
            return err
        year = _int_or_none(request.GET.get('year', timezone.now().year))
        month = _int_or_none(request.GET.get('month', timezone.now().month))
        if year is None or month is None or not (2000 <= year <= 2100 and 1 <= month <= 12):
            return Response({'detail': 'Invalid year or month'}, status=400)
        snapshots = list(SystemInfo.objects.filter(hostname__iexact=hostname, timestamp__year=year, timestamp__month=month)
                         .values('timestamp', 'boot_time'))
        _localise(snapshots)
        daily = defaultdict(list)
        for snap in snapshots:
            daily[snap['timestamp'].day].append(snap)
        results = []
        for day in range(1, calendar.monthrange(year, month)[1] + 1):
            snaps = daily.get(day, [])
            hours = 0.0
            if snaps:
                day_start = datetime(year, month, day, tzinfo=snaps[0]['timestamp'].tzinfo).timestamp()
                hours = _calculate_daily_uptime(snaps, day_start) / 3600.0
            results.append({'day': day, 'date': f'{year}-{month:02d}-{day:02d}', 'total_hours': round(hours, 2),
                            'active': bool(snaps), 'boot_sessions': len(set(_boot_keys(snaps).values())) or (1 if snaps else 0)})
        return Response({'item_id': int(request.GET['item_id']), 'hostname': hostname, 'year': year, 'month': month, 'days': results})


class AnalyticsIntradayView(ScopedAPIView):
    roles = ADMIN_ASSISTANT

    def get(self, request):
        from datetime import datetime

        hostname, err = _analytics_hostname(self, request)
        if err:
            return err
        date_str = request.GET.get('date')
        if not date_str:
            return Response({'detail': 'Date is required'}, status=400)
        try:
            dt = datetime.strptime(date_str, '%Y-%m-%d')
        except ValueError:
            return Response({'detail': 'Invalid date format'}, status=400)
        snapshots = list(SystemInfo.objects.filter(hostname__iexact=hostname, timestamp__date=dt.date())
                         .order_by('timestamp').values('timestamp', 'boot_time'))
        _localise(snapshots)
        return Response({'item_id': int(request.GET['item_id']), 'hostname': hostname, 'date': date_str,
                         'timeline': intraday_blocks(snapshots)})


class MonitoringConfigView(ScopedAPIView):
    roles = ADMIN_ONLY

    def get(self, request):
        return Response(MonitoringConfigSerializer(MonitoringConfig.get_config()).data)

    def patch(self, request):
        config = MonitoringConfig.get_config()
        ser = MonitoringConfigSerializer(config, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        switching_off = config.remote_actions_enabled and ser.validated_data.get('remote_actions_enabled') is False
        ser.save()
        if switching_off:
            # "Off" also stops actions still waiting (switching back on must not release them).
            _cancel_waiting_actions(reason='Cancelled: remote actions were switched off.')
        return Response(MonitoringConfigSerializer(config).data)


# ─── People & assignments (admin) ────────────────────────────────────────────

def _bust_user_list_cache():
    try:
        cache.delete(USER_LIST_CACHE_KEY)
    except Exception:
        pass


USER_LIST_CACHE_KEY = 'user_list_v1'
USER_LIST_CACHE_TTL = 60 * 5


class AssignmentError(ValueError):
    pass


def _password_problem(password, user=None):
    """First reason Django's password rules (settings.AUTH_PASSWORD_VALIDATORS) refuse it, or None."""
    from django.contrib.auth.password_validation import validate_password
    from django.core.exceptions import ValidationError as DjangoValidationError
    if not password:
        return 'Password is required.'
    try:
        validate_password(password, user)
    except DjangoValidationError as e:
        return e.messages[0]
    return None


USERNAME_MAX = User._meta.get_field('username').max_length
EMAIL_MAX = User._meta.get_field('email').max_length


def _username_problem(username, exclude_pk=None):
    from django.core.exceptions import ValidationError as DjangoValidationError
    if len(username) < 3:
        return 'Username must be at least 3 characters.'
    if len(username) > USERNAME_MAX:
        return f'Username must be at most {USERNAME_MAX} characters.'
    try:
        User.username_validator(username)
    except DjangoValidationError:
        return 'Use only letters, numbers and @ . + - _ (no spaces).'
    if User.objects.filter(username__iexact=username).exclude(pk=exclude_pk).exists():
        return 'This username is already taken.'
    return None


def _email_problem(email, exclude_pk=None):
    from django.core.exceptions import ValidationError as DjangoValidationError
    from django.core.validators import validate_email
    if not email:
        return 'Email is required.'
    if len(email) > EMAIL_MAX:
        return f'Email must be at most {EMAIL_MAX} characters.'
    try:
        validate_email(email)
    except DjangoValidationError:
        return 'Enter a valid email address.'
    if User.objects.filter(email__iexact=email).exclude(pk=exclude_pk).exists():
        return 'An account with this email already exists.'
    return None


def _last_admin_problem(user):
    """Why this account must keep its Administrator role and stay, or None."""
    admins = User.objects.filter(role=Role.ADMINISTRATOR, is_active=True).exclude(pk=user.pk)
    if user.role == Role.ADMINISTRATOR and not admins.exists():
        return 'This is the only administrator. Make someone else an administrator first.'
    supers = User.objects.filter(is_superuser=True, is_active=True).exclude(pk=user.pk)
    if user.is_superuser and not supers.exists():
        return 'This is the only superuser. Create another superuser first.'
    return None


def _end_assignments(user):
    """Stop a person's lab duties from today, keeping the history of past ones. Returns how many changed."""
    today = timezone.now().date()
    yesterday = today - timedelta(days=1)
    mine = LabAssignment.objects.filter(user=user)
    future = mine.filter(start_date__gt=today)
    current = mine.filter(Q(start_date__isnull=True) | Q(start_date__lte=today)).filter(
        Q(end_date__isnull=True) | Q(end_date__gte=today))
    changed = future.count() + current.count()
    future.delete()
    # Started today (or made today without a start): nothing to keep. Earlier: it ends yesterday,
    # so the record of who held the lab stays.
    current.filter(Q(start_date=today) | Q(start_date__isnull=True, assigned_at__date__gte=today)).delete()
    current.update(end_date=yesterday)
    for lab in user.instructor_labs.all():
        lab.instructors.remove(user)
    for lab in user.assistant_labs.all():
        lab.assistants.remove(user)
    return changed


def _remove_account(user):
    """Delete an account without erasing the work it is part of.

    Faults, requests, ratings and maintenance checks belong to the labs' history and to other
    people's records, so an account that has any is closed instead: it can no longer sign in, its
    e-mail and password are removed and it leaves every list, but its name stays on that history.
    """
    from monitoring.models import RemoteCommand

    _end_assignments(user)
    Notification.objects.filter(recipient=user).delete()
    has_history = (
        FaultReport.objects.filter(Q(reported_by=user) | Q(resolved_by=user)).exists()
        or ResolutionFeedback.objects.filter(Q(staff=user) | Q(rated_by=user)).exists()
        or ResourceRequest.objects.filter(Q(requested_by=user) | Q(provided_by=user) | Q(forwarded_by=user)).exists()
        or EquipmentRequest.objects.filter(requested_by=user).exists()
        or MaintenanceVisit.objects.filter(performed_by=user).exists()
        or LabAssignment.objects.filter(user=user).exists()
        or RemoteCommand.objects.filter(requested_by=user).exists()
    )
    if not has_history:
        user.delete()
        return
    user.is_active = False
    user.role = Role.NO_ROLES
    user.is_staff = user.is_superuser = user.can_run_actions = False
    user.email = f'deleted-{user.pk}@deleted.invalid'
    user.set_unusable_password()
    user.save()


def _create_assignment(*, lab, user, role_type, start_date, end_date, assigned_by):
    """Create one LabAssignment after the role, date and limit checks. Raises AssignmentError."""
    expected_role = INCHARGE if role_type == LabAssignment.ROLE_INCHARGE else ASSISTANT
    if user.role != expected_role:
        raise AssignmentError(f'User must have the "{expected_role}" role to be assigned as {role_type}.')
    if start_date and end_date and end_date < start_date:
        raise AssignmentError('end_date must not be before start_date.')
    today = timezone.now().date()
    if end_date and end_date < today:
        raise AssignmentError('"Until" is in the past, so the assignment would never be active.')
    # Without a start the assignment counts from today, not from forever (scores would charge past checks).
    start_date = start_date or today
    locked = PrivilegesConfig.objects.select_for_update().filter(pk=PrivilegesConfig.get_config().pk).first()
    config = locked or PrivilegesConfig.get_config()
    effective_start = start_date or timezone.now().date()
    overlap = LabAssignment.objects.filter(lab=lab, role_type=role_type).filter(
        Q(start_date__isnull=True) | Q(start_date__lte=(end_date or timezone.datetime.max.date())),
        Q(end_date__isnull=True) | Q(end_date__gte=effective_start),
    )
    label = expected_role
    if overlap.filter(user=user).exists():
        raise AssignmentError(f'{user.username} is already assigned as {label} for {lab.lab_name} during the selected period.')
    per_lab_limit = config.max_incharges_per_lab if role_type == LabAssignment.ROLE_INCHARGE else config.max_assistants_per_lab
    if overlap.count() >= per_lab_limit:
        raise AssignmentError(f'{lab.lab_name} already has {overlap.count()} active {label}(s) in that period (limit: {per_lab_limit}).')
    limit = config.max_labs_per_incharge if role_type == LabAssignment.ROLE_INCHARGE else config.max_labs_per_assistant
    concurrent = LabAssignment.objects.filter(user=user, role_type=role_type).filter(
        Q(start_date__isnull=True) | Q(start_date__lte=(end_date or timezone.datetime.max.date())),
        Q(end_date__isnull=True) | Q(end_date__gte=effective_start),
    ).count()
    if concurrent >= limit:
        raise AssignmentError(f'{user.username} already has {concurrent} concurrent assignment(s) (limit: {limit}).')
    assignment = LabAssignment.objects.create(
        lab=lab, user=user, role_type=role_type, start_date=start_date, end_date=end_date, assigned_by=assigned_by,
    )
    # Keep the legacy M2M in sync for backward compatibility.
    (lab.instructors if role_type == LabAssignment.ROLE_INCHARGE else lab.assistants).add(user)
    return assignment


class UserListView(ScopedAPIView):
    roles = ADMIN_ONLY

    def get(self, request):
        role = request.GET.get('role', '').strip()
        base_qs = User.objects.filter(is_active=True).prefetch_related('lab_assignments__lab').order_by('username')
        if role:
            users = base_qs.filter(role=role)
            return Response(UserSerializer(users, many=True).data)
        cached = cache.get(USER_LIST_CACHE_KEY)
        if cached is not None:
            return Response(cached)
        data = UserSerializer(base_qs, many=True).data
        cache.set(USER_LIST_CACHE_KEY, data, USER_LIST_CACHE_TTL)
        return Response(data)


class AdminCreateUserView(ScopedAPIView):
    """Create an account with its role and, optionally, its lab assignments in one step."""
    roles = ADMIN_ONLY

    def post(self, request):
        username = _as_str(request.data.get('username', ''))
        email = _as_str(request.data.get('email', '')).lower()
        password = request.data.get('password', '') or ''
        role = request.data.get('role', Role.NO_ROLES)
        errors = {}
        problem = _username_problem(username)
        if problem:
            errors['username'] = problem
        problem = _email_problem(email)
        if problem:
            errors['email'] = problem
        problem = _password_problem(password, User(username=username, email=email))
        if problem:
            errors['password'] = problem
        if role not in Role.values:
            errors['role'] = 'Invalid role.'
        assignments_in = request.data.get('assignments') or []
        if not isinstance(assignments_in, list):
            errors['assignments'] = 'assignments must be a list.'
            assignments_in = []
        assignment_ser = LabAssignmentInputSerializer(data=assignments_in, many=True)
        if not assignment_ser.is_valid():
            errors['assignments'] = assignment_ser.errors
        elif assignments_in and role not in LAB_STAFF:
            errors['assignments'] = 'Only Lab Incharge and Lab Assistant accounts can be assigned to labs.'
        if errors:
            return Response(errors, status=400)

        try:
            with transaction.atomic():
                user = User.objects.create_user(username=username, email=email, password=password, role=role)
                for a in assignment_ser.validated_data:
                    _create_assignment(
                        lab=a['lab'], user=user, role_type=a['role_type'], start_date=a.get('start_date'),
                        end_date=a.get('end_date'), assigned_by=request.user,
                    )
        except AssignmentError as e:
            return Response({'detail': str(e)}, status=400)
        _bust_user_list_cache()
        user = User.objects.prefetch_related('lab_assignments__lab').get(pk=user.pk)
        return Response({'user': UserSerializer(user).data}, status=status.HTTP_201_CREATED)


class UserDetailView(ScopedAPIView):
    roles = ADMIN_ONLY

    def patch(self, request, pk):
        user = Scope.get_or_404(User.objects.filter(is_active=True), pk=pk)
        if user.is_superuser and not request.user.is_superuser:
            return Response({'detail': 'Only a superuser can change a superuser account.'}, status=403)
        old_role = user.role
        if 'email' in request.data:
            problem = _email_problem(_as_str(request.data.get('email', '')).lower(), exclude_pk=user.pk)
            if problem:
                return Response({'email': problem}, status=400)
        ser = UserUpdateSerializer(user, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        new_role = ser.validated_data.get('role', old_role)
        if user.pk == request.user.pk and new_role != old_role:
            return Response({'detail': 'You cannot change your own role.'}, status=400)
        if old_role == Role.ADMINISTRATOR and new_role != old_role:
            problem = _last_admin_problem(user)
            if problem:
                return Response({'detail': problem}, status=400)
        revoked = 0
        with transaction.atomic():
            ser.save()
            if old_role != user.role and old_role in LAB_STAFF:
                revoked = _end_assignments(user)
        _bust_user_list_cache()
        data = UserSerializer(user).data
        data['revoked_assignments'] = revoked
        return Response(data)

    def delete(self, request, pk):
        user = Scope.get_or_404(User.objects.filter(is_active=True), pk=pk)
        if user.pk == request.user.pk:
            return Response({'detail': 'You cannot delete your own account.'}, status=400)
        if user.is_superuser and not request.user.is_superuser:
            return Response({'detail': 'Only a superuser can delete another superuser.'}, status=403)
        problem = _last_admin_problem(user)
        if problem:
            return Response({'detail': problem}, status=400)
        username = user.username
        with transaction.atomic():
            _remove_account(user)
        _bust_user_list_cache()
        return Response({'detail': f'User "{username}" deleted.'})


class UserPrivilegesStatsView(ScopedAPIView):
    roles = ADMIN_ONLY

    def get(self, request):
        active = LabAssignment.active_qs()
        config = PrivilegesConfig.get_config()
        return Response({
            'total_users': User.objects.filter(is_active=True).count(),
            'unassigned_users': User.objects.filter(role=Role.NO_ROLES, is_active=True).count(),
            'total_labs': Lab.objects.count(),
            'labs_without_instructor': Lab.objects.exclude(
                id__in=active.filter(role_type=LabAssignment.ROLE_INCHARGE).values('lab_id')).count(),
            'labs_without_assistant': Lab.objects.exclude(
                id__in=active.filter(role_type=LabAssignment.ROLE_ASSISTANT).values('lab_id')).count(),
            'max_labs_per_incharge': config.max_labs_per_incharge,
            'max_labs_per_assistant': config.max_labs_per_assistant,
        })


class LabAssignmentListView(ScopedAPIView):
    """GET: Admin — all (filter ?lab_id= / ?user_id=); lab staff — own active. POST: Admin."""
    role_policy = {'GET': WORKING_ROLES, 'POST': ADMIN_ONLY}

    def get(self, request):
        qs = LabAssignment.objects.select_related('lab', 'user', 'assigned_by')
        if not self.scope.is_admin:
            qs = LabAssignment.active_qs().select_related('lab', 'user', 'assigned_by').filter(user=request.user)
            data = LabAssignmentSerializer(qs.order_by('lab__lab_name'), many=True).data
            return Response({'count': len(data), 'results': data})
        lab_id = _int_or_none(request.GET.get('lab_id'))
        user_id = _int_or_none(request.GET.get('user_id'))
        if lab_id is not None:
            qs = qs.filter(lab_id=lab_id)
        if user_id is not None:
            qs = qs.filter(user_id=user_id)
        data = LabAssignmentSerializer(qs.order_by('-assigned_at'), many=True).data
        return Response({'count': len(data), 'results': data})

    def post(self, request):
        ser = LabAssignmentCreateSerializer(data=request.data)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        try:
            with transaction.atomic():
                assignment = _create_assignment(
                    lab=ser.validated_data['lab'], user=ser.validated_data['user'],
                    role_type=ser.validated_data['role_type'], start_date=ser.validated_data.get('start_date'),
                    end_date=ser.validated_data.get('end_date'), assigned_by=request.user,
                )
        except AssignmentError as e:
            return Response({'detail': str(e)}, status=400)
        _bust_user_list_cache()
        return Response(LabAssignmentSerializer(assignment).data, status=201)


class LabAssignmentDetailView(ScopedAPIView):
    roles = ADMIN_ONLY

    def delete(self, request, pk):
        assignment = Scope.get_or_404(LabAssignment.objects.select_related('lab', 'user'), pk=pk)
        lab, user, role_type = assignment.lab, assignment.user, assignment.role_type
        with transaction.atomic():
            assignment.delete()
            if not LabAssignment.objects.filter(user=user, lab=lab, role_type=role_type).exists():
                (lab.instructors if role_type == LabAssignment.ROLE_INCHARGE else lab.assistants).remove(user)
        _bust_user_list_cache()
        return Response(status=204)


class PrivilegesConfigView(ScopedAPIView):
    roles = ADMIN_ONLY

    def get(self, request):
        return Response(PrivilegesConfigSerializer(PrivilegesConfig.get_config()).data)

    def patch(self, request):
        config = PrivilegesConfig.get_config()
        ser = PrivilegesConfigSerializer(config, data=request.data, partial=True)
        if not ser.is_valid():
            return Response(ser.errors, status=400)
        ser.save()
        return Response(PrivilegesConfigSerializer(config).data)


# ─── Profile (every account, including No Roles) ─────────────────────────────

class DeleteAccountView(ScopedAPIView):
    roles = ANY_ACCOUNT

    def delete(self, request):
        user = request.user
        password = request.data.get('password') or request.data.get('current_password') or ''
        if not password or not user.check_password(password):
            return Response({'detail': 'Enter your current password to delete your account.'}, status=400)
        problem = _last_admin_problem(user)
        if problem:
            return Response({'detail': problem}, status=400)
        with transaction.atomic():
            logout(request)
            _remove_account(user)
        _bust_user_list_cache()
        return Response({'detail': 'Account deleted.'})


class ProfileUpdateView(ScopedAPIView):
    """Update username, email or password after verifying the current password."""
    roles = ANY_ACCOUNT

    def post(self, request):
        from django.contrib.auth import update_session_auth_hash

        user = request.user
        action = _as_str(request.data.get('action', ''))
        new_value = _as_str(request.data.get('new_value', ''))
        if not user.check_password(request.data.get('current_password', '')):
            return Response({'current_password': 'Current password is incorrect.'}, status=400)
        if action == 'change_username':
            problem = _username_problem(new_value, exclude_pk=user.pk)
            if problem:
                return Response({'new_value': problem}, status=400)
            user.username = new_value
        elif action == 'change_email':
            problem = _email_problem(new_value.lower(), exclude_pk=user.pk)
            if problem:
                return Response({'new_value': problem}, status=400)
            user.email = new_value.lower()
        elif action == 'change_password':
            problem = _password_problem(new_value, user)
            if problem:
                return Response({'new_value': problem}, status=400)
            user.set_password(new_value)
        else:
            return Response({'detail': 'Invalid action.'}, status=400)
        user.save()
        _bust_user_list_cache()
        if action == 'change_password':
            update_session_auth_hash(request, user)
        return Response(_me_payload(user))


__all__ = ['get_scope']
