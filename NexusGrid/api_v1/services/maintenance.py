"""
api_v1/services/maintenance.py
==============================
Scheduled (preventive) maintenance: check windows, their state, and the
per-assistant on-time record used by services/performance.py.

A MaintenancePlan cuts time from its start date into back-to-back windows of
``frequency_days``. Window k runs from start + k*f to start + (k+1)*f - 1.
The lab's assistant logs the check once inside the window (it cannot be
back-dated), so a logged check is on time by definition.

  done     a visit was logged for the window; credited to whoever logged it
  missed   the window ended with no visit; charged to the lab's assistant on
           the window's last day (no one, if the lab had no assistant then)
  open     the current window, not done yet
  paused   the plan was paused at some point in the window: nobody is charged

Windows that ended before the plan was created are not tracked: a start date
in the past aligns the schedule but never charges anyone for checks that did
not exist yet.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from django.utils import timezone

from login_manager.models import User
from system_layout.models import LabAssignment, MaintenancePlan, MaintenanceVisit

RECENT_WINDOWS = 6


def window_bounds(plan, k: int) -> tuple[date, date]:
    start = plan.start_date + timedelta(days=k * plan.frequency_days)
    return start, start + timedelta(days=plan.frequency_days - 1)


def window_index(plan, day: date) -> int | None:
    """Index of the window containing ``day``; None before the plan starts."""
    if day < plan.start_date:
        return None
    return (day - plan.start_date).days // plan.frequency_days


def first_tracked_window(plan) -> int:
    """The window the plan was created in (or its first window, if created before it starts)."""
    return window_index(plan, timezone.localtime(plan.created_at).date()) or 0


def _pause_ranges(plan, today):
    out = []
    for item in plan.pauses or []:
        try:
            s = date.fromisoformat(item[0])
            e = date.fromisoformat(item[1]) if item[1] else today
        except (TypeError, ValueError, IndexError):
            continue
        out.append((s, e))
    return out


def window_paused(plan, ws: date, we: date, today: date) -> bool:
    """True if the plan was paused on any day of the window ws..we."""
    return any(s <= we and e >= ws for s, e in _pause_ranges(plan, today))


def record_pause(plan, active: bool, today: date | None = None):
    """Keep plan.pauses in step with a change of is_active (call before saving)."""
    today = today or timezone.localdate()
    pauses = [list(p) for p in (plan.pauses or [])]
    if not active and plan.is_active:
        pauses.append([today.isoformat(), None])
    elif active and not plan.is_active:
        if pauses and pauses[-1][1] is None:
            pauses[-1][1] = today.isoformat()
    plan.pauses = pauses


class _Assignees:
    """Who was the assistant of a lab on a given day."""

    def __init__(self, lab_ids):
        self.rows = defaultdict(list)
        for lab_id, user_id, s, e, made in (LabAssignment.objects
                                            .filter(lab_id__in=lab_ids, role_type=LabAssignment.ROLE_ASSISTANT)
                                            .values_list('lab_id', 'user_id', 'start_date', 'end_date', 'assigned_at')):
            # No start date: responsible from the day it was made, not for checks missed before it existed.
            self.rows[lab_id].append((user_id, s or timezone.localtime(made).date(), e))

    def on(self, lab_id, day):
        for user_id, s, e in self.rows.get(lab_id, ()):
            if (s is None or s <= day) and (e is None or e >= day):
                return user_id
        return None


def _visits_by_plan(plans):
    out = defaultdict(dict)
    for v in (MaintenanceVisit.objects.filter(plan__in=plans)
              .select_related('performed_by').order_by('window_start')):
        out[v.plan_id][v.window_start] = v
    return out


def _visit_dict(v):
    if v is None:
        return None
    return {'performed_by': v.performed_by.username, 'performed_on': v.performed_on.isoformat(), 'notes': v.notes}


def plan_rows(plans, today: date | None = None) -> list[dict]:
    """API payload for each plan: its current window and recent history."""
    today = today or timezone.localdate()
    plans = list(plans)
    visits = _visits_by_plan(plans)
    assignees = _Assignees({p.lab_id for p in plans})
    names = dict(User.objects.filter(id__in={uid for rows in assignees.rows.values() for uid, _, _ in rows})
                 .values_list('id', 'username'))

    rows = []
    for p in plans:
        k_now = window_index(p, today)
        current, recent = None, []
        if k_now is not None:
            ws, we = window_bounds(p, k_now)
            v = visits[p.id].get(ws)
            current = {'start': ws.isoformat(), 'end': we.isoformat(), 'days_left': (we - today).days,
                       'done': v is not None, 'visit': _visit_dict(v)}
            for k in range(max(first_tracked_window(p), k_now - RECENT_WINDOWS + 1), k_now + 1):
                ws, we = window_bounds(p, k)
                v = visits[p.id].get(ws)
                state = 'done' if v else ('paused' if window_paused(p, ws, we, today)
                                          else 'open' if k == k_now else 'missed')
                recent.append({'start': ws.isoformat(), 'end': we.isoformat(), 'state': state, 'visit': _visit_dict(v)})
        assistant_id = assignees.on(p.lab_id, today)
        rows.append({
            'id': p.id,
            'lab_id': p.lab_id,
            'lab_name': p.lab.lab_name,
            'title': p.title,
            'checklist': p.checklist,
            'frequency_days': p.frequency_days,
            'start_date': p.start_date.isoformat(),
            'is_active': p.is_active,
            'assistant': names.get(assistant_id),
            'current': current,
            'recent': recent,
        })
    return rows


def maintenance_record(start: date, end: date, today: date | None = None) -> dict[int, dict]:
    """Per user: checks done and missed in windows that end in start..end.

    The window still open at ``end`` also counts once its check is done, so
    early work shows up straight away.
    """
    today = today or timezone.localdate()
    # Paused plans too: checks done before the pause still count, paused windows are skipped below.
    plans = list(MaintenancePlan.objects.filter(start_date__lte=end))
    visits = _visits_by_plan(plans)
    assignees = _Assignees({p.lab_id for p in plans})
    record = defaultdict(lambda: {'done': 0, 'missed': 0})
    for p in plans:
        k_first = max(window_index(p, max(start, p.start_date)), first_tracked_window(p))
        k_last = window_index(p, end)
        for k in range(k_first, k_last + 1):
            ws, we = window_bounds(p, k)
            v = visits[p.id].get(ws)
            if v is not None:
                if we >= start:
                    record[v.performed_by_id]['done'] += 1
            elif we < today and start <= we <= end and not window_paused(p, ws, we, today):
                uid = assignees.on(p.lab_id, we)
                if uid:
                    record[uid]['missed'] += 1
    return dict(record)


def plans_for_scope(scope):
    qs = MaintenancePlan.objects.select_related('lab')
    if scope.lab_ids is not None:
        qs = qs.filter(lab_id__in=scope.lab_ids)
    return qs


def open_checks(scope, within_days: int = 3, today: date | None = None) -> dict:
    """Active checks in my labs not yet done this window, and how many of those close within ``within_days``."""
    today = today or timezone.localdate()
    plans = list(plans_for_scope(scope).filter(is_active=True, start_date__lte=today))
    done = set(MaintenanceVisit.objects.filter(plan__in=plans).values_list('plan_id', 'window_start'))
    out = {'open': 0, 'due_soon': 0}
    for p in plans:
        ws, we = window_bounds(p, window_index(p, today))
        if (p.id, ws) not in done:
            out['open'] += 1
            out['due_soon'] += (we - today).days <= within_days
    return out

