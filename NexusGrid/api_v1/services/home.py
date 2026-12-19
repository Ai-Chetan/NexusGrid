"""Home page payloads, one per role.

Each function returns only what that role acts on:
  Administrator -> labs needing attention, stale and unassigned work,
                   accounts waiting for access, spending.
  Lab Assistant -> work queue in my labs: open faults by urgency, pending
                   requests, offline machines.
  Lab Incharge  -> health of my labs, progress of what I reported.
"""
from __future__ import annotations

from datetime import timedelta

from django.db.models import Count, DecimalField, F, Q, Sum
from django.utils import timezone

from faults.models import FaultReport
from login_manager.models import User
from monitoring.models import SystemCurrent
from resources.models import EquipmentRequest, ResourceRequest
from system_layout.models import Lab, LabAssignment, System

from .maintenance import open_checks

OPEN_FAULT_STATUSES = ('unaddressed', 'in-progress', 'scheduled')
STALE_AFTER_DAYS = 7
OFFLINE_ATTENTION_RATIO = 0.25


def _age_days(dt, now):
    return max(0, (now - dt).days) if dt else None


def _fault_row(f, now):
    s = f.system_name
    return {
        'id': f.fault_id,
        'host': s.host_name or '',
        'item_id': s.layout_item_id,
        'lab': s.lab.lab_name if s.lab_id else None,
        'lab_id': s.lab_id,
        'risk': f.risk_factor,
        'status': f.status,
        'type': f.fault_type,
        'summary': (f.description or '')[:140],
        'reported_at': f.reported_at.isoformat(),
        'age_days': _age_days(f.reported_at, now),
        'reported_by': f.reported_by.username,
        'resolved_at': f.resolved_at.isoformat() if f.resolved_at else None,
    }


def _request_row(r, now):
    s = r.system_name
    return {
        'id': r.resource_id,
        'host': s.host_name or '',
        'item_id': s.layout_item_id,
        'lab': s.lab.lab_name if s.lab_id else None,
        'lab_id': s.lab_id,
        'name': r.resource_name,
        'quantity': r.quantity,
        'cost': float(r.cost),
        'status': r.status,
        'requested_at': r.requested_at.isoformat(),
        'age_days': _age_days(r.requested_at, now),
        'requested_by': r.requested_by.username,
        'provided_at': r.provided_at.isoformat() if r.provided_at else None,
        'with_admin': r.forwarded_at is not None,
    }


def _health_states(host_keys: set[str] | None) -> dict[str, tuple[str, object]]:
    qs = SystemCurrent.objects.all()
    if host_keys is not None:
        qs = qs.filter(hostname_key__in=host_keys)
    return {k: (state, seen) for k, state, seen in qs.values_list('hostname_key', 'health_state', 'last_seen_at')}


def lab_health(lab_qs, *, restricted: bool) -> tuple[list[dict], list[dict]]:
    """Per-lab health rows and the offline machines behind them."""
    now = timezone.now()
    stale_cutoff = now - timedelta(days=STALE_AFTER_DAYS)
    labs = list(lab_qs.order_by('lab_name').values('id', 'lab_name', 'lab_code', 'layout_item_id', 'location'))
    ids = [lab['id'] for lab in labs]

    systems = list(
        System.objects.filter(lab_id__in=ids)
        .values('id', 'lab_id', 'host_name', 'status', 'layout_item_id')
    )
    keys = {(s['host_name'] or '').strip().lower() for s in systems if s['host_name']}
    states = _health_states(keys if restricted else None)

    per_lab = {i: {'systems': 0, 'offline': 0, 'non_functional': 0} for i in ids}
    offline_rows = []
    for s in systems:
        row = per_lab[s['lab_id']]
        row['systems'] += 1
        if s['status'] == 'non-functional':
            row['non_functional'] += 1
        state = states.get((s['host_name'] or '').strip().lower())
        if state and state[0] != SystemCurrent.STATE_ONLINE:
            row['offline'] += 1
            offline_rows.append({
                'system_id': s['id'], 'host': s['host_name'], 'item_id': s['layout_item_id'],
                'lab_id': s['lab_id'], 'status': s['status'],
                'last_seen': state[1].isoformat() if state[1] else None,
            })

    fault_agg = {
        r['system_name__lab_id']: r
        for r in FaultReport.objects
        .filter(system_name__lab_id__in=ids, status__in=OPEN_FAULT_STATUSES)
        .values('system_name__lab_id')
        .annotate(
            open=Count('fault_id'),
            stale=Count('fault_id', filter=Q(reported_at__lt=stale_cutoff)),
            critical=Count('fault_id', filter=Q(risk_factor__gte=4)),
        )
    }
    req_agg = {
        r['system_name__lab_id']: r
        for r in ResourceRequest.objects
        .filter(system_name__lab_id__in=ids, status='Pending')
        .values('system_name__lab_id')
        .annotate(pending=Count('resource_id'), stale=Count('resource_id', filter=Q(requested_at__lt=stale_cutoff)))
    }
    staffed: dict[int, set[str]] = {}
    for lab_id, role_type in LabAssignment.active_qs().filter(lab_id__in=ids).values_list('lab_id', 'role_type'):
        staffed.setdefault(lab_id, set()).add(role_type)

    lab_names = {lab['id']: lab['lab_name'] for lab in labs}
    for row in offline_rows:
        row['lab'] = lab_names.get(row['lab_id'])

    rows = []
    for lab in labs:
        sys_row = per_lab[lab['id']]
        f = fault_agg.get(lab['id'], {})
        r = req_agg.get(lab['id'], {})
        roles = staffed.get(lab['id'], set())
        row = {
            'id': lab['id'],
            'name': lab['lab_name'],
            'code': lab['lab_code'],
            'room_id': lab['layout_item_id'],
            'location': lab['location'],
            **sys_row,
            'open_faults': f.get('open', 0),
            'stale_faults': f.get('stale', 0),
            'critical_faults': f.get('critical', 0),
            'pending_requests': r.get('pending', 0),
            'stale_requests': r.get('stale', 0),
            'has_incharge': LabAssignment.ROLE_INCHARGE in roles,
            'has_assistant': LabAssignment.ROLE_ASSISTANT in roles,
        }
        reasons = []
        if not row['has_assistant']:
            reasons.append('no_assistant')
        if not row['has_incharge']:
            reasons.append('no_incharge')
        if row['critical_faults']:
            reasons.append('critical_faults')
        if row['stale_faults'] or row['stale_requests']:
            reasons.append('stale_work')
        if row['systems'] and row['offline'] >= max(1, round(row['systems'] * OFFLINE_ATTENTION_RATIO)):
            reasons.append('many_offline')
        row['attention'] = reasons
        rows.append(row)
    return rows, offline_rows


def _attention_score(row):
    weights = {'critical_faults': 4, 'no_assistant': 3, 'stale_work': 2, 'many_offline': 2, 'no_incharge': 1}
    return (sum(weights[r] for r in row['attention']), row['open_faults'] + row['pending_requests'])


def admin_home(scope) -> dict:
    now = timezone.now()
    stale_cutoff = now - timedelta(days=STALE_AFTER_DAYS)
    rows, offline = lab_health(Lab.objects.all(), restricted=False)
    attention = sorted((r for r in rows if r['attention']), key=_attention_score, reverse=True)
    unstaffed_lab_ids = [r['id'] for r in rows if not r['has_assistant']]

    open_faults = FaultReport.objects.filter(status__in=OPEN_FAULT_STATUSES)
    pending = ResourceRequest.objects.filter(status='Pending')
    stale_faults = (
        open_faults.filter(reported_at__lt=stale_cutoff)
        .select_related('system_name__lab', 'reported_by').order_by('reported_at')[:10]
    )
    stale_requests = (
        pending.filter(requested_at__lt=stale_cutoff)
        .select_related('system_name__lab', 'requested_by').order_by('requested_at')[:10]
    )
    # Work nobody can progress: in a lab with no active assistant, or on a
    # machine that is not placed in any lab.
    unassigned_q = Q(system_name__lab_id__in=unstaffed_lab_ids) | Q(system_name__lab__isnull=True)

    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    prev_month_start = (month_start - timedelta(days=1)).replace(day=1)
    line_total = Sum(F('cost') * F('quantity'), output_field=DecimalField(max_digits=16, decimal_places=2))
    fulfilled = ResourceRequest.objects.filter(status='Fulfilled')
    issued = EquipmentRequest.objects.filter(status='Issued')

    def spent(**when):
        """Lab resources supplied plus staff equipment issued in a period."""
        lab = fulfilled.filter(**{f'provided_at__{k}': v for k, v in when.items()}).aggregate(t=line_total)['t'] or 0
        staff = issued.filter(**{f'status_changed_at__{k}': v for k, v in when.items()}).aggregate(t=line_total)['t'] or 0
        return lab + staff

    this_month = spent(gte=month_start)
    last_month = spent(gte=prev_month_start, lt=month_start)

    waiting = User.objects.filter(role='No Roles', is_active=True).order_by('-date_joined')
    return {
        'role': 'Administrator',
        'totals': {
            'labs': len(rows),
            'labs_needing_attention': len(attention),
            'systems': sum(r['systems'] for r in rows),
            'offline': len(offline),
            'open_faults': open_faults.count(),
            'pending_requests': pending.count(),
            'forwarded_requests': pending.filter(forwarded_at__isnull=False).count(),
            'equipment_pending': EquipmentRequest.objects.filter(status='Pending').count(),
            'equipment_submitted': EquipmentRequest.objects.filter(status='Submitted').count(),
        },
        'labs_needing_attention': attention[:25],
        'stale_faults': [_fault_row(f, now) for f in stale_faults],
        'stale_requests': [_request_row(r, now) for r in stale_requests],
        # The lists stop at 10; the headings show the real totals.
        'stale_fault_count': open_faults.filter(reported_at__lt=stale_cutoff).count(),
        'stale_request_count': pending.filter(requested_at__lt=stale_cutoff).count(),
        'unassigned_work': {
            'faults': open_faults.filter(unassigned_q).count(),
            'requests': pending.filter(unassigned_q).count(),
            'labs_without_assistant': len(unstaffed_lab_ids),
        },
        'waiting_accounts': {
            'count': waiting.count(),
            'recent': [{'id': u.id, 'username': u.username, 'date_joined': u.date_joined.isoformat()} for u in waiting[:5]],
        },
        'spending': {
            'this_month': float(this_month),
            'last_month': float(last_month),
            'pending_requests': pending.count(),
        },
        'stale_after_days': STALE_AFTER_DAYS,
    }


def assistant_home(scope) -> dict:
    now = timezone.now()
    rows, offline = lab_health(scope.labs(), restricted=True)
    faults = (
        FaultReport.objects.filter(system_name__lab_id__in=scope.lab_ids, status__in=OPEN_FAULT_STATUSES)
        .select_related('system_name__lab', 'reported_by')
        .order_by('-risk_factor', 'reported_at')
    )
    requests = (
        ResourceRequest.objects
        .filter(system_name__lab_id__in=scope.lab_ids, status='Pending', forwarded_at__isnull=True)
        .select_related('system_name__lab', 'requested_by')
        .order_by('requested_at')
    )
    offline.sort(key=lambda r: r['last_seen'] or '')
    return {
        'role': 'Lab Assistant',
        'labs': rows,
        'faults': {'count': faults.count(), 'items': [_fault_row(f, now) for f in faults[:50]]},
        'requests': {'count': requests.count(), 'items': [_request_row(r, now) for r in requests[:50]]},
        'offline': {'count': len(offline), 'items': offline[:100]},
        'maintenance': open_checks(scope),
        'stale_after_days': STALE_AFTER_DAYS,
    }


def incharge_home(scope) -> dict:
    now = timezone.now()
    recent = now - timedelta(days=14)
    rows, _offline = lab_health(scope.labs(), restricted=True)
    my_faults = (
        FaultReport.objects.filter(reported_by=scope.user)
        .filter(Q(status__in=OPEN_FAULT_STATUSES) | Q(resolved_at__gte=recent) | Q(reported_at__gte=recent))
        .select_related('system_name__lab', 'reported_by')
        .order_by('-reported_at')[:30]
    )
    my_requests = (
        ResourceRequest.objects.filter(requested_by=scope.user)
        .filter(Q(status='Pending') | Q(provided_at__gte=recent) | Q(requested_at__gte=recent))
        .select_related('system_name__lab', 'requested_by')
        .order_by('-requested_at')[:30]
    )
    return {
        'role': 'Lab Incharge',
        'labs': rows,
        'my_faults': [_fault_row(f, now) for f in my_faults],
        'my_requests': [_request_row(r, now) for r in my_requests],
        'stale_after_days': STALE_AFTER_DAYS,
    }
