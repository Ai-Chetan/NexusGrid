"""Daily-uptime calculation shared by ingest and analytics views.

Extracted from api_v1/views.py (AUD-MAINT-002). Server-authoritative:
daily totals are derived from stored snapshots grouped by boot session.
"""
from collections import defaultdict
from datetime import datetime


# Boot times from one boot differ by fractions of a second between agent processes (psutil derives
# them from the clock), so every agent restart looked like a new session and was counted again.
SAME_BOOT_SECONDS = 30


def _boot_keys(snapshots):
    """Map each reported boot_time to one key per real boot (times within SAME_BOOT_SECONDS)."""
    keys, current, last = {}, None, None
    for bt in sorted({s['boot_time'] for s in snapshots if s['boot_time'] is not None}):
        if last is None or bt - last > SAME_BOOT_SECONDS:
            current = bt
        keys[bt] = current
        last = bt
    return keys


def calculate_daily_uptime(snapshots, day_start_ts=None):
    sessions = defaultdict(list)
    keys = _boot_keys(snapshots)
    for s in snapshots:
        sessions[keys.get(s['boot_time'])].append(s['timestamp'].timestamp())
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
    # Overlapping sessions can never add up to more than the day itself.
    return min(total_seconds, 24 * 3600)


def intraday_blocks(snapshots, gap=300):
    """On-periods for one day, on the same rule as calculate_daily_uptime so the day view and the
    daily total agree: a boot session runs from its boot (if that was today) or its first report,
    to its last report. Snapshots without a boot time fall back to splitting on reporting gaps.
    `snapshots` must be ordered by timestamp and cover a single day."""
    if not snapshots:
        return []
    first = snapshots[0]['timestamp']
    day_start = first.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    blocks, sessions, loose = [], {}, []
    keys = _boot_keys(snapshots)
    for s in snapshots:
        ts = s['timestamp'].timestamp()
        if s['boot_time'] is None:
            loose.append(ts)
        else:
            sessions.setdefault(keys[s['boot_time']], []).append(ts)
    for boot, stamps in sessions.items():
        start = boot if day_start <= boot <= stamps[0] else stamps[0]
        blocks.append({'start': start, 'end': stamps[-1], 'boot_time': boot})
    run = None
    for ts in loose:
        if run and ts - run['end'] <= gap:
            run['end'] = ts
        else:
            run = {'start': ts, 'end': ts, 'boot_time': ts}
            blocks.append(run)
    return sorted(blocks, key=lambda b: b['start'])
