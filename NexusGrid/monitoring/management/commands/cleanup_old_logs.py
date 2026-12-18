from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from monitoring.models import MachineActivity, SystemInfo
from system_layout.models import MonitoringConfig


class Command(BaseCommand):
    help = 'Delete telemetry and sign-in/app history older than the configured retention periods.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--retention-days',
            type=int,
            default=None,
            help='Days of logs to retain. '
                 'If not provided, uses MonitoringConfig.max_log_retention_days.',
        )
        parser.add_argument(
            '--dry-run',
            action='store_true',
            default=False,
            help='Show how many records would be deleted without actually deleting them.',
        )

    def handle(self, *args, **options):
        config = MonitoringConfig.get_config()
        activity = MachineActivity.objects.filter(
            last_seen_at__lt=timezone.now() - timedelta(days=max(1, config.activity_retention_days)))
        if options['dry_run']:
            self.stdout.write(self.style.WARNING(f'DRY RUN: Would delete {activity.count()} sign-in/app record(s).'))
        else:
            self.stdout.write(self.style.SUCCESS(f'Deleted {activity.delete()[0]} sign-in/app record(s).'))

        retention_days = options['retention_days']
        if retention_days is None:
            retention_days = config.max_log_retention_days
        retention_days = max(1, int(retention_days))

        cutoff = timezone.now() - timedelta(days=retention_days)
        queryset = SystemInfo.objects.filter(timestamp__lt=cutoff)

        if options['dry_run']:
            count = queryset.count()
            self.stdout.write(
                self.style.WARNING(
                    f'DRY RUN: Would delete {count} SystemInfo record(s) older than '
                    f'{retention_days} days (cutoff: {cutoff.isoformat()}).'
                )
            )
        else:
            # Batched deletes avoid one long lock on a large table.
            count = 0
            while True:
                batch_ids = list(queryset.values_list('pk', flat=True)[:1000])
                if not batch_ids:
                    break
                deleted, _ = SystemInfo.objects.filter(pk__in=batch_ids).delete()
                count += deleted
                if deleted < 1000:
                    break
            self.stdout.write(
                self.style.SUCCESS(
                    f'Deleted {count} SystemInfo record(s) older than '
                    f'{retention_days} days (cutoff: {cutoff.isoformat()}).'
                )
            )