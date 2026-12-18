"""Who may do what, and on which records: the single source of access rules.

Two layers, both deny-by-default:

1. ``RoleAccess`` (a DRF permission) checks the *role* against the view's
   declared policy. A view states ``roles = {...}`` for every method, or
   ``role_policy = {'GET': {...}, 'POST': {...}}`` per method. A view that
   declares nothing is closed to everybody. ``No Roles`` accounts appear only
   in ``ANY_ACCOUNT``, which is used by the profile endpoints.

2. ``Scope`` decides *which records* a signed-in user can reach. Every view
   narrows its querysets through it (``scope.faults(qs)``, ``scope.systems()``,
   ...) and fetches single objects with ``scope.get_or_404``. Administrators
   see everything; Lab Assistants and Lab Incharges see the labs they hold an
   active assignment for; everybody else sees nothing.

See Documentation/ROLE_ACCESS.md for the table these rules implement.
"""
from __future__ import annotations

from django.db.models import Q, QuerySet
from django.http import Http404
from rest_framework.permissions import BasePermission
from rest_framework.views import APIView

from login_manager.models import Role

ADMIN = Role.ADMINISTRATOR.value
INCHARGE = Role.LAB_INCHARGE.value
ASSISTANT = Role.LAB_ASSISTANT.value
NO_ROLES = Role.NO_ROLES.value

ADMIN_ONLY = frozenset({ADMIN})
ASSISTANT_ONLY = frozenset({ASSISTANT})
ADMIN_ASSISTANT = frozenset({ADMIN, ASSISTANT})
LAB_STAFF = frozenset({INCHARGE, ASSISTANT})
WORKING_ROLES = frozenset({ADMIN, INCHARGE, ASSISTANT})
ANY_ACCOUNT = frozenset({ADMIN, INCHARGE, ASSISTANT, NO_ROLES})


class RoleAccess(BasePermission):
    """Allow a request only when the view's policy names the user's role."""

    message = 'Your role does not allow this action.'

    def has_permission(self, request, view):
        user = request.user
        if not (user and user.is_authenticated and user.is_active):
            return False
        method = 'GET' if request.method in ('HEAD', 'OPTIONS') else request.method
        policy = getattr(view, 'role_policy', None)
        allowed = policy.get(method) if policy is not None else getattr(view, 'roles', None)
        return bool(allowed) and user.role in allowed


class ScopedAPIView(APIView):
    """Base class for every signed-in API view: closed unless it declares roles."""

    permission_classes = [RoleAccess]
    roles: frozenset | None = None
    role_policy: dict | None = None

    @property
    def scope(self) -> 'Scope':
        return get_scope(self.request)


class Scope:
    """The set of labs, rooms and records one user may reach."""

    def __init__(self, user):
        from system_layout.models import LabAssignment

        self.user = user
        self.role = getattr(user, 'role', None)
        self.is_admin = self.role == ADMIN
        if self.is_admin:
            self.lab_ids = None          # None = unrestricted
            self.room_ids = None
        elif self.role in LAB_STAFF:
            rows = list(
                LabAssignment.active_qs()
                .filter(user=user)
                .values_list('lab_id', 'lab__layout_item_id')
            )
            self.lab_ids = frozenset(r[0] for r in rows)
            self.room_ids = frozenset(r[1] for r in rows if r[1] is not None)
        else:
            self.lab_ids = frozenset()
            self.room_ids = frozenset()

    # ── Membership tests ──────────────────────────────────────────────────
    @property
    def has_any_lab(self) -> bool:
        return self.is_admin or bool(self.lab_ids)

    def has_lab(self, lab_id) -> bool:
        return self.is_admin or (lab_id is not None and lab_id in self.lab_ids)

    def has_room(self, room_id) -> bool:
        return self.is_admin or (room_id is not None and room_id in self.room_ids)

    def has_item(self, item) -> bool:
        """A layout item is visible when it is one of my rooms or sits directly in one."""
        if self.is_admin:
            return True
        return item is not None and (item.id in self.room_ids or item.parent_id in self.room_ids)

    def has_system(self, system) -> bool:
        return self.is_admin or (system is not None and self.has_lab(system.lab_id))

    # ── Layout editing (Admin: anything; Assistant: devices in my rooms) ──
    def can_edit_item(self, item) -> bool:
        from system_layout.models import SYSTEM_TYPES

        if self.is_admin:
            return True
        return (
            self.role == ASSISTANT
            and item.item_type in SYSTEM_TYPES
            and item.parent_id in self.room_ids
        )

    def can_create_under(self, parent, item_type) -> bool:
        from system_layout.models import SYSTEM_TYPES

        if self.is_admin:
            return True
        return (
            self.role == ASSISTANT
            and parent is not None
            and parent.id in self.room_ids
            and item_type in SYSTEM_TYPES
        )

    # ── Querysets ─────────────────────────────────────────────────────────
    def labs(self, qs: QuerySet | None = None) -> QuerySet:
        from system_layout.models import Lab

        qs = Lab.objects.all() if qs is None else qs
        return qs if self.is_admin else qs.filter(id__in=self.lab_ids)

    def systems(self, qs: QuerySet | None = None) -> QuerySet:
        from system_layout.models import System

        qs = System.objects.all() if qs is None else qs
        return qs if self.is_admin else qs.filter(lab_id__in=self.lab_ids)

    def layout_items(self, qs: QuerySet | None = None) -> QuerySet:
        from system_layout.models import LayoutItem

        qs = LayoutItem.objects.all() if qs is None else qs
        if self.is_admin:
            return qs
        return qs.filter(Q(id__in=self.room_ids) | Q(parent_id__in=self.room_ids))

    def faults(self, qs: QuerySet | None = None) -> QuerySet:
        """Admin: all. Assistant: my labs + my own reports. Incharge: my own reports."""
        from faults.models import FaultReport

        qs = FaultReport.objects.all() if qs is None else qs
        if self.is_admin:
            return qs
        if self.role == ASSISTANT:
            return qs.filter(Q(system_name__lab_id__in=self.lab_ids) | Q(reported_by=self.user))
        if self.role == INCHARGE:
            return qs.filter(reported_by=self.user)
        return qs.none()

    def resources(self, qs: QuerySet | None = None) -> QuerySet:
        """Same shape as faults: Assistant handles their labs, Incharge tracks own."""
        from resources.models import ResourceRequest

        qs = ResourceRequest.objects.all() if qs is None else qs
        if self.is_admin:
            return qs
        if self.role == ASSISTANT:
            return qs.filter(Q(system_name__lab_id__in=self.lab_ids) | Q(requested_by=self.user))
        if self.role == INCHARGE:
            return qs.filter(requested_by=self.user)
        return qs.none()

    def equipment(self, qs: QuerySet | None = None) -> QuerySet:
        """Admin: all. Lab staff: only what they asked for themselves."""
        from resources.models import EquipmentRequest

        qs = EquipmentRequest.objects.all() if qs is None else qs
        if self.is_admin:
            return qs
        return qs.filter(requested_by=self.user) if self.role in LAB_STAFF else qs.none()

    def remote_commands(self, qs: QuerySet | None = None) -> QuerySet:
        """Admin: all. Assistant: actions on machines in my labs, and my own."""
        from monitoring.models import RemoteCommand

        qs = RemoteCommand.objects.all() if qs is None else qs
        if self.is_admin:
            return qs
        if self.role == ASSISTANT:
            return qs.filter(Q(system__lab_id__in=self.lab_ids) | Q(requested_by=self.user))
        return qs.none()

    @property
    def can_run_actions(self) -> bool:
        """Remote actions: switched on in Settings, and an Admin or a permitted Assistant."""
        from system_layout.models import MonitoringConfig

        permitted = self.is_admin or (self.role == ASSISTANT and self.user.can_run_actions)
        return permitted and MonitoringConfig.get_config().remote_actions_enabled

    def monitored_hostname_keys(self) -> set[str] | None:
        """Lower-cased host names this user may see telemetry for (None = all)."""
        if self.is_admin:
            return None
        return {
            (h or '').strip().lower()
            for h in self.systems().values_list('host_name', flat=True)
            if h
        }

    # ── Single-object fetch ───────────────────────────────────────────────
    @staticmethod
    def get_or_404(qs: QuerySet, **lookup):
        """Fetch from an already-scoped queryset. Out of scope looks like missing."""
        obj = qs.filter(**lookup).first()
        if obj is None:
            raise Http404
        return obj


def get_scope(request) -> Scope:
    """One Scope per request (assignment lookup runs once)."""
    cached = getattr(request, '_nexusgrid_scope', None)
    if cached is None or cached.user is not request.user:
        cached = Scope(request.user)
        request._nexusgrid_scope = cached
    return cached
