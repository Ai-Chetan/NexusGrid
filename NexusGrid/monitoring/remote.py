"""Queue of remote actions. Machines ask for their own actions; nothing connects to them."""
import uuid
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from system_layout.models import MonitoringConfig

from .models import AgentCredential, RemoteCommand, SystemCurrent


def not_ready_reasons(systems):
    """{system_id: why it cannot take an action now}. Machines that can are left out."""
    keys = {s.id: (s.host_name or '').strip().lower() for s in systems}
    enrolled = set(AgentCredential.objects.filter(hostname_key__in=keys.values()).values_list('hostname_key', flat=True))
    cutoff = timezone.now() - timedelta(minutes=MonitoringConfig.get_config().offline_detection_threshold_minutes)
    online = set(
        SystemCurrent.objects.filter(hostname_key__in=keys.values(), health_state=SystemCurrent.STATE_ONLINE, last_seen_at__gte=cutoff)
        .values_list('hostname_key', flat=True)
    )
    reasons = {}
    for system_id, key in keys.items():
        if key not in enrolled:
            reasons[system_id] = 'needs the current agent installed'
        elif key not in online:
            reasons[system_id] = 'is not reporting'
    return reasons


def queue(systems, action, message, user):
    now = timezone.now()
    batch = uuid.uuid4()
    return RemoteCommand.objects.bulk_create([
        RemoteCommand(
            batch=batch, hostname=s.host_name.strip(), hostname_key=s.host_name.strip().lower(), system=s, action=action,
            message=message, requested_by=user, requested_by_name=user.username,
            expires_at=now + RemoteCommand.EXPIRES_AFTER,
        ) for s in systems
    ])


def take(hostname_key):
    """Hand a machine its waiting actions. Each is handed out once, so none can run twice."""
    now = timezone.now()
    with transaction.atomic():
        rows = list(
            RemoteCommand.objects.select_for_update()
            .filter(hostname_key=hostname_key, status=RemoteCommand.PENDING, expires_at__gt=now).order_by('id')[:10]
        )
        RemoteCommand.objects.filter(pk__in=[r.pk for r in rows]).update(status=RemoteCommand.SENT, sent_at=now)
    return rows
