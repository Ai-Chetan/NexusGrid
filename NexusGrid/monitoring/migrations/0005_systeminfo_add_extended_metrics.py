from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('monitoring', '0004_rename_disk_usage_systeminfo_memory_usage_percent_and_more'),
    ]

    # Portable AddField operations (replaces the Postgres-only RunSQL
    # ADD COLUMN IF NOT EXISTS form). Already-applied deployments record
    # this migration as applied, so this only affects fresh databases.
    operations = [
                migrations.AddField(
                    model_name='systeminfo',
                    name='cpu_load_avg',
                    field=models.JSONField(blank=True, help_text='System load average values', null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='swap_total',
                    field=models.FloatField(blank=True, help_text='GB', null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='swap_used',
                    field=models.FloatField(blank=True, help_text='GB', null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='swap_usage_percent',
                    field=models.FloatField(blank=True, help_text='Percentage 0-100', null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='disk_read_bytes',
                    field=models.BigIntegerField(blank=True, null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='disk_write_bytes',
                    field=models.BigIntegerField(blank=True, null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='top_processes',
                    field=models.JSONField(blank=True, null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='gpu_available',
                    field=models.BooleanField(blank=True, null=True),
                ),
                migrations.AddField(
                    model_name='systeminfo',
                    name='gpu_stats',
                    field=models.JSONField(blank=True, null=True),
                ),
    ]
