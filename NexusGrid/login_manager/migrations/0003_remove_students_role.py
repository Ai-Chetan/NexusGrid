"""Remove the Students role.

Existing Students accounts become No Roles accounts. The accounts themselves,
and the fault reports and resource requests they filed, are kept unchanged.
"""
from django.db import migrations, models


def students_to_no_roles(apps, schema_editor):
    User = apps.get_model('login_manager', 'User')
    User.objects.filter(role='Students').update(role='No Roles')


class Migration(migrations.Migration):

    dependencies = [
        ('login_manager', '0002_delete_otplog'),
    ]

    operations = [
        # Irreversible in meaning: once converted we cannot tell former
        # students from other No Roles accounts, so reversing is a no-op.
        migrations.RunPython(students_to_no_roles, migrations.RunPython.noop),
        migrations.AlterField(
            model_name='user',
            name='role',
            field=models.CharField(
                choices=[
                    ('Administrator', 'Administrator'),
                    ('Lab Incharge', 'Lab Incharge'),
                    ('Lab Assistant', 'Lab Assistant'),
                    ('No Roles', 'No Roles'),
                ],
                db_index=True,
                default='No Roles',
                max_length=20,
            ),
        ),
    ]
