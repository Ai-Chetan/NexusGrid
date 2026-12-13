from datetime import datetime, timezone as dt_tz

from django.test import SimpleTestCase

from api_v1.services.uptime import calculate_daily_uptime, intraday_blocks


def at(h, m=0):
    return datetime(2026, 11, 6, h, m, tzinfo=dt_tz.utc)


class IntradayBlocksTests(SimpleTestCase):
    def test_sparse_session_runs_from_boot_and_matches_daily_total(self):
        boot = at(9, 30).timestamp()
        snaps = [{'timestamp': at(9, 52), 'boot_time': boot}, {'timestamp': at(16, 58), 'boot_time': boot}]
        blocks = intraday_blocks(snaps)
        self.assertEqual(blocks, [{'start': boot, 'end': at(16, 58).timestamp(), 'boot_time': boot}])
        self.assertEqual(sum(b['end'] - b['start'] for b in blocks), calculate_daily_uptime(snaps))

    def test_session_booted_yesterday_starts_at_first_report(self):
        boot = datetime(2026, 11, 5, 22, tzinfo=dt_tz.utc).timestamp()
        snaps = [{'timestamp': at(1), 'boot_time': boot}, {'timestamp': at(2), 'boot_time': boot}]
        self.assertEqual(intraday_blocks(snaps)[0]['start'], at(1).timestamp())

    def test_reboot_splits_and_missing_boot_time_splits_on_gaps(self):
        snaps = [
            {'timestamp': at(8), 'boot_time': at(7, 55).timestamp()},
            {'timestamp': at(10), 'boot_time': at(9, 58).timestamp()},
            {'timestamp': at(12), 'boot_time': None},
            {'timestamp': at(12, 4), 'boot_time': None},
            {'timestamp': at(13), 'boot_time': None},
        ]
        blocks = intraday_blocks(snaps)
        self.assertEqual(len(blocks), 4)
        self.assertEqual(blocks[2]['end'] - blocks[2]['start'], 240)
        self.assertEqual([b['start'] for b in blocks], sorted(b['start'] for b in blocks))
