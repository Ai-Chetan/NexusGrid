"""
api_v1/services/performance.py
==============================
Performance scorecard for Lab Assistants (the tech support staff), used to
rank them over a period and pick who earns an incentive.

Components:

  volume   faults resolved, each weighted by its risk factor (1-5), so a
           critical fix counts five times a trivial one
  speed    average time from report to resolution (faster is better)
  quality  share of fixes that held: a fix fails when the same machine gets a
           new fault of the same type within REPEAT_WINDOW_DAYS of being
           resolved ("repeat"), or when the reporting Lab Incharge files a
           complaint about it
  rating   average Lab Incharge rating (1-5) of the assistant's fixes; an
           assistant nobody has rated yet gets the neutral midpoint
  maint.   share of scheduled maintenance checks done on time (see
           services/maintenance.py); an assistant with no checks due in the
           period is scored on the other components
  support  resource requests fulfilled

Each component is scaled to 0-100 (volume, speed and support against the
other ranked assistants), then combined with WEIGHTS. A component nobody
scored on (for example no requests were fulfilled, or no ratings were given,
by anyone) is left out and the other weights are rescaled. Ratings and
complaints count in the period they were given.
Assistants with fewer than MIN_RESOLVED_TO_RANK resolved faults are listed
but not ranked, so one quick fix cannot top the board.
"""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from datetime import date, timedelta

from faults.models import FaultReport, ResolutionFeedback
from login_manager.models import Role, User
from resources.models import ResourceRequest
from system_layout.models import LabAssignment

from .maintenance import maintenance_record

WEIGHTS: dict[str, int] = {'volume': 25, 'speed': 15, 'quality': 20, 'rating': 15, 'maintenance': 15, 'support': 10}
NEUTRAL_RATING = 3.0
REPEAT_WINDOW_DAYS = 7
MIN_RESOLVED_TO_RANK = 3
# Averages below this are treated as equal, so a few minutes' difference
# between very fast assistants does not swing the speed score.
SPEED_FLOOR_HOURS = 1.0
AWARDS = {1: 'Gold', 2: 'Silver', 3: 'Bronze'}


def _repeat_flags(resolved_rows):
    """For each resolved fault, whether the same machine got a fault of the same type soon after."""
    if not resolved_rows:
        return []
    systems = {r['system_name_id'] for r in resolved_rows}
    first = min(r['resolved_at'] for r in resolved_rows)
    last = max(r['resolved_at'] for r in resolved_rows) + timedelta(days=REPEAT_WINDOW_DAYS)
    later = defaultdict(list)
    for f in (FaultReport.objects
              .filter(system_name_id__in=systems, reported_at__gt=first, reported_at__lte=last)
              .values('system_name_id', 'fault_type', 'reported_at')
              .order_by('reported_at')):
        later[(f['system_name_id'], f['fault_type'])].append(f['reported_at'])
    flags = []
    for r in resolved_rows:
        times = later.get((r['system_name_id'], r['fault_type']), [])
        window_end = r['resolved_at'] + timedelta(days=REPEAT_WINDOW_DAYS)
        # Any report strictly after the fix and within the window.
        i = bisect_right(times, r['resolved_at'])
        flags.append(i < len(times) and times[i] <= window_end)
    return flags


def staff_performance(start: date, end: date) -> dict:
    """Scorecard and ranking of every Lab Assistant for resolutions dated start..end (inclusive)."""
    assistants = list(User.objects.filter(role=Role.LAB_ASSISTANT).order_by('username'))
    ids = [u.id for u in assistants]

    resolved_rows = list(
        FaultReport.objects
        .filter(status='resolved', resolved_by_id__in=ids, resolved_at__isnull=False,
                resolved_at__date__gte=start, resolved_at__date__lte=end)
        .values('resolved_by_id', 'risk_factor', 'reported_at', 'resolved_at', 'system_name_id', 'fault_type')
    )
    repeats = _repeat_flags(resolved_rows)

    stats = {uid: {'resolved': 0, 'points': 0, 'hours': 0.0, 'repeat': 0, 'critical': 0} for uid in ids}
    for row, repeat in zip(resolved_rows, repeats):
        s = stats[row['resolved_by_id']]
        s['resolved'] += 1
        s['points'] += row['risk_factor']
        s['critical'] += row['risk_factor'] >= 4
        s['hours'] += max((row['resolved_at'] - row['reported_at']).total_seconds(), 0) / 3600
        s['repeat'] += repeat

    fulfilled = defaultdict(int)
    for uid in (ResourceRequest.objects
                .filter(status='Fulfilled', provided_by_id__in=ids, provided_at__isnull=False,
                        provided_at__date__gte=start, provided_at__date__lte=end)
                .values_list('provided_by_id', flat=True)):
        fulfilled[uid] += 1

    ratings = defaultdict(list)
    complaints = defaultdict(int)
    for uid, rating, is_complaint in (ResolutionFeedback.objects
                                      .filter(staff_id__in=ids, created_at__date__gte=start, created_at__date__lte=end)
                                      .values_list('staff_id', 'rating', 'is_complaint')):
        ratings[uid].append(rating)
        complaints[uid] += is_complaint

    checks = maintenance_record(start, end)

    labs = defaultdict(list)
    for uid, name in (LabAssignment.active_qs()
                      .filter(user_id__in=ids, role_type=LabAssignment.ROLE_ASSISTANT)
                      .values_list('user_id', 'lab__lab_name').order_by('lab__lab_name')):
        labs[uid].append(name)

    rows = []
    for u in assistants:
        s = stats[u.id]
        n = s['resolved']
        rows.append({
            'user_id': u.id,
            'username': u.username,
            'labs': labs[u.id],
            'faults_resolved': n,
            'critical_resolved': s['critical'],
            'severity_points': s['points'],
            'avg_resolution_hours': round(s['hours'] / n, 1) if n else None,
            'repeat_faults': s['repeat'],
            'requests_fulfilled': fulfilled[u.id],
            'ratings_count': len(ratings[u.id]),
            'avg_rating': round(sum(ratings[u.id]) / len(ratings[u.id]), 2) if ratings[u.id] else None,
            'complaints': complaints[u.id],
            'checks_done': checks.get(u.id, {}).get('done', 0),
            'checks_missed': checks.get(u.id, {}).get('missed', 0),
            'eligible': n >= MIN_RESOLVED_TO_RANK,
            'components': None,
            'score': None,
            'rank': None,
            'award': None,
        })

    ranked = [r for r in rows if r['eligible']]
    if ranked:
        max_points = max(r['severity_points'] for r in ranked)
        fastest = min(max(r['avg_resolution_hours'], SPEED_FLOOR_HOURS) for r in ranked)
        max_fulfilled = max(r['requests_fulfilled'] for r in ranked)
        anyone_rated = any(r['ratings_count'] for r in ranked)
        dropped = {k for k, empty in (('support', max_fulfilled == 0), ('rating', not anyone_rated)) if empty}
        for r in ranked:
            checks_due = r['checks_done'] + r['checks_missed']
            comp = {
                'volume': 100 * r['severity_points'] / max_points,
                'speed': 100 * fastest / max(r['avg_resolution_hours'], SPEED_FLOOR_HOURS),
                'quality': 100 * max(0.0, 1 - (r['repeat_faults'] + r['complaints']) / r['faults_resolved']),
                'rating': (100 * ((r['avg_rating'] or NEUTRAL_RATING) - 1) / 4) if anyone_rated else None,
                'maintenance': 100 * r['checks_done'] / checks_due if checks_due else None,
                'support': 100 * r['requests_fulfilled'] / max_fulfilled if max_fulfilled else None,
            }
            r['components'] = {k: (round(v, 1) if v is not None else None) for k, v in comp.items()}
            active = {k: w for k, w in WEIGHTS.items() if k not in dropped and comp[k] is not None}
            r['score'] = round(sum(comp[k] * w for k, w in active.items()) / sum(active.values()), 1)
        ranked.sort(key=lambda r: (-r['score'], -r['faults_resolved'], r['avg_resolution_hours'], r['username']))
        for i, r in enumerate(ranked, 1):
            r['rank'] = i
            r['award'] = AWARDS.get(i)

    rows.sort(key=lambda r: (r['rank'] is None, r['rank'] or 0, -r['faults_resolved'], r['username']))
    return {
        'start': start.isoformat(),
        'end': end.isoformat(),
        'ranked_count': len(ranked),
        'method': {
            'weights': WEIGHTS,
            'min_resolved_to_rank': MIN_RESOLVED_TO_RANK,
            'repeat_window_days': REPEAT_WINDOW_DAYS,
            'neutral_rating': NEUTRAL_RATING,
        },
        'staff': rows,
    }
