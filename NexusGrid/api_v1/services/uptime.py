"""Daily-uptime calculation shared by ingest and analytics views.

Extracted from api_v1/views.py (AUD-MAINT-002). Server-authoritative:
daily totals are derived from stored snapshots grouped by boot session.
"""
from collections import defaultdict
from datetime import datetime


def calculate_daily_uptime(snapshots, day_start_ts=None):
    sessions = defaultdict(list)
    for s in snapshots:
        sessions[s['boot_time']].append(s['timestamp'].timestamp())
    total_seconds = 0.0
    for boot_time, timestamps in sessions.items():
        if boot_time is None:
            timestamps.sort()
            acc = 0.0
            for i in range(1, len(timestamps)):
                gap = timestamps[i] - timestamps[i - 1]
                if 0 < gap < 300:
                    acc += gap
            total_seconds += acc
            continue

        min_seen = min(timestamps)
        max_seen = max(timestamps)
        if day_start_ts is None:
            first_dt = datetime.fromtimestamp(min_seen, tz=snapshots[0]['timestamp'].tzinfo)
            day_start = first_dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        else:
            day_start = day_start_ts
        if boot_time >= day_start:
            total_seconds += max(0, max_seen - boot_time)
        else:
            total_seconds += max(0, max_seen - min_seen)
    return total_seconds
