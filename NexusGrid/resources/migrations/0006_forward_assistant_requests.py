"""Requests raised by Lab Assistants are decided by administrators.

Existing ones are marked as forwarded from the day they were raised, so they
appear with the administrators like new ones. Nothing else is changed.
"""
from django.db import migrations
from django.db.models import F


def forward_assistant_requests(apps, schema_editor):
    ResourceRequest = apps.get_model('resources', 'ResourceRequest')
    ResourceRequest.objects.filter(requested_by__role='Lab Assistant', forwarded_at__isnull=True).update(
        forwarded_at=F('requested_at'), forwarded_by=F('requested_by'))


class Migration(migrations.Migration):

    dependencies = [
        ('resources', '0005_equipment_and_forwarding'),
        ('login_manager', '0003_remove_students_role'),
    ]

    operations = [
        migrations.RunPython(forward_assistant_requests, migrations.RunPython.noop),
    ]
