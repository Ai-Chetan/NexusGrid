"""Turns "who is signed in and what is running now" reports into history rows.

Each report describes the present. Rows that are still true get a new
``last_seen_at``; rows that are no longer true end where they were last seen.
Agents send how long something has been going on, not a start time, so a wrong
clock on a lab machine does not matter.
"""
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from .models import MachineActivity

MAX_ROWS = {MachineActivity.LOGIN: 20, MachineActivity.APP: 150}
# Reports are a minute apart; a start this much later than the last sighting is a new stretch.
RESTART_MARGIN = timedelta(seconds=5)
# A row not seen for this long has ended, even if the machine never said so.
STALE_AFTER = timedelta(minutes=5)


def _clean(items, kind, now):
    """{(username, app_name): started_at} from untrusted agent input."""
    out = {}
    for item in (items if isinstance(items, list) else [])[:MAX_ROWS[kind]]:
        if not isinstance(item, dict):
            continue
        user = str(item.get('user') or '').strip()[:255]
        app = str(item.get('app') or '').strip()[:255] if kind == MachineActivity.APP else ''
        try:
            seconds = min(max(float(item.get('seconds', 0)), 0), 366 * 86400)
        except (TypeError, ValueError):
            continue
        if not user or seconds != seconds or (kind == MachineActivity.APP and not app):
            continue
        started = now - timedelta(seconds=seconds)
        key = (user, app)
        out[key] = min(started, out.get(key, started))
    return out


def record(hostname_key, report, now=None):
    if not isinstance(report, dict):
        return
    now = now or timezone.now()
    with transaction.atomic():
        for kind, field in ((MachineActivity.LOGIN, 'logins'), (MachineActivity.APP, 'apps')):
            current = _clean(report.get(field), kind, now)
            still, ended = [], []
            for row in MachineActivity.objects.filter(hostname_key=hostname_key, kind=kind, ended_at__isnull=True):
                key = (row.username, row.app_name)
                started = current.get(key)
                if started is not None and started <= row.last_seen_at + RESTART_MARGIN:
                    still.append(row.pk)
                    del current[key]
                else:
                    row.ended_at = row.last_seen_at
                    ended.append(row)
            MachineActivity.objects.filter(pk__in=still).update(last_seen_at=now)
            MachineActivity.objects.bulk_update(ended, ['ended_at'])
            MachineActivity.objects.bulk_create([
                MachineActivity(hostname_key=hostname_key, kind=kind, username=user, app_name=app,
                                started_at=started, last_seen_at=now)
                for (user, app), started in current.items()
            ])


def close_all(hostname_key):
    """The machine is shutting down: everything on it ends now."""
    now = timezone.now()
    MachineActivity.objects.filter(hostname_key=hostname_key, ended_at__isnull=True).update(ended_at=now, last_seen_at=now)


def ended_at(row):
    if row.ended_at:
        return row.ended_at
    return row.last_seen_at if timezone.now() - row.last_seen_at > STALE_AFTER else None
