"""Device host names must be unique ignoring letter case.

Telemetry, remote actions and agent tokens are matched on the lower-cased host name, so
"itl2-pc01" in one lab and "ITL2-PC01" in another were treated as the same computer.
"""
from django.db import migrations, models
from django.db.models.functions import Lower


def refuse_clashes(apps, schema_editor):
    System = apps.get_model('system_layout', 'System')
    seen, clashes = {}, []
    for pk, name in System.objects.exclude(host_name__isnull=True).exclude(host_name='').values_list('id', 'host_name'):
        key = name.strip().lower()
        if key in seen:
            clashes.append(f'{seen[key]!r} and {name!r}')
        else:
            seen[key] = name
    if clashes:
        raise RuntimeError(
            'Rename these devices so that no two share a name ignoring letter case, then migrate again: '
            + '; '.join(clashes)
        )


class Migration(migrations.Migration):

    dependencies = [
        ('system_layout', '0013_activity_and_remote_settings'),
    ]

    operations = [
        migrations.RunPython(refuse_clashes, migrations.RunPython.noop),
        migrations.RemoveConstraint(model_name='system', name='system_host_name_unique_nonempty'),
        migrations.AddConstraint(
            model_name='system',
            constraint=models.UniqueConstraint(
                Lower('host_name'), condition=models.Q(host_name__gt=''), name='system_host_name_unique_ci',
            ),
        ),
    ]
