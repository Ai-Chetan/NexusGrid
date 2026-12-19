from django.db import migrations, models


def pause_open_plans(apps, schema_editor):
    """Plans paused before this change: count them as paused from today (their earlier history is unknown)."""
    from django.utils import timezone

    MaintenancePlan = apps.get_model('system_layout', 'MaintenancePlan')
    today = timezone.localdate().isoformat()
    for plan in MaintenancePlan.objects.filter(is_active=False):
        plan.pauses = [[today, None]]
        plan.save(update_fields=['pauses'])


class Migration(migrations.Migration):

    dependencies = [
        ('system_layout', '0014_host_name_unique_ignoring_case'),
    ]

    operations = [
        migrations.AddField(
            model_name='maintenanceplan',
            name='pauses',
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.RunPython(pause_open_plans, migrations.RunPython.noop),
    ]
