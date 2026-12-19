import hashlib
import hmac
import json
import logging
import math
import os
import secrets
from datetime import timedelta
from django.conf import settings
from django.core.cache import cache
from django.http import JsonResponse, HttpResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST
from django.utils import timezone
from django.db import IntegrityError, transaction
from django.db.models import Q
from . import activity, release, remote
from .models import AgentCredential, RemoteCommand, SystemInfo, SystemCurrent
from system_layout.models import MonitoringConfig, System, LayoutItem, SYSTEM_TYPES, set_reported_status

logger = logging.getLogger(__name__)

MAX_INGEST_BYTES = 256 * 1024
_METRICS_CACHE_KEYS = ['report_metrics_v1', 'monitoring_latest_v1']


def _bust_metrics_cache():
    try:
        cache.delete_many(_METRICS_CACHE_KEYS)
    except Exception:
        pass


def _expected_agent_token():
    return getattr(settings, 'NEXUSGRID_AGENT_TOKEN', '') or os.environ.get('NEXUSGRID_AGENT_TOKEN', '')


def _agent_token_ok(request):
    expected = _expected_agent_token()
    supplied = request.headers.get('X-Agent-Token') or request.META.get('HTTP_X_AGENT_TOKEN', '')
    return bool(expected) and hmac.compare_digest(supplied or '', expected)


def _token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _agent_gate(request):
    """Fail closed (SEC-001). Returns (machine credential or None, error response or None).

    A machine's own token identifies it. The shared enrolment token is still
    accepted for telemetry from machines that have not enrolled yet.
    """
    supplied = request.headers.get('X-Agent-Token') or ''
    credential = AgentCredential.objects.filter(token_hash=_token_hash(supplied)).first() if supplied else None
    if credential:
        return credential, None
    if not _expected_agent_token():
        logger.error('agent.auth.unconfigured path=%s', request.path)
        return None, JsonResponse({'error': 'Agent token is not configured on the server.'}, status=503)
    if not _agent_token_ok(request):
        logger.warning('agent.auth.rejected path=%s ip=%s', request.path, request.META.get('REMOTE_ADDR'))
        return None, JsonResponse({'error': 'Unauthorized agent.'}, status=401)
    return None, None


def _wrong_machine(credential, hostname):
    """A machine may speak only for itself, and an enrolled one only with its own token."""
    key = hostname.lower()
    if credential.hostname_key == key if credential else not AgentCredential.objects.filter(hostname_key=key).exists():
        return None
    logger.warning('agent.auth.wrong_machine hostname=%s', hostname)
    return JsonResponse({'error': 'This token does not belong to this machine.'}, status=403)


def _json_object(request):
    try:
        data = json.loads(request.body)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


@csrf_exempt
@require_POST
def enroll_agent(request):
    """Give a machine its own token, once. Re-enrolling needs an administrator to reset it."""
    if not _expected_agent_token():
        return JsonResponse({'error': 'Agent token is not configured on the server.'}, status=503)
    if not _agent_token_ok(request):
        return JsonResponse({'error': 'Wrong enrolment token.'}, status=401)
    hostname = str((_json_object(request) or {}).get('hostname') or '').strip()
    if not hostname or len(hostname) > 255:
        return JsonResponse({'error': 'hostname is required'}, status=400)
    token = secrets.token_urlsafe(32)
    try:
        with transaction.atomic():
            AgentCredential.objects.create(hostname_key=hostname.lower(), token_hash=_token_hash(token))
    except IntegrityError:
        return JsonResponse({'error': 'This machine is already enrolled. An administrator can reset its agent on the machine page.'}, status=409)
    logger.info('agent.enrolled hostname=%s', hostname)
    return JsonResponse({'token': token}, status=201)


@csrf_exempt
@require_POST
def agent_commands(request):
    """A machine collects its waiting actions. Needs its own token, not the shared one."""
    credential, denied = _agent_gate(request)
    if denied:
        return denied
    if credential is None:
        return JsonResponse({'error': 'This machine is not enrolled.'}, status=403)
    if not MonitoringConfig.get_config().remote_actions_enabled:
        return JsonResponse({'remote_actions': False, 'commands': []})
    return JsonResponse({'remote_actions': True, 'commands': [
        {'id': c.id, 'action': c.action, 'message': c.message, 'from': c.requested_by_name}
        for c in remote.take(credential.hostname_key)
    ]})


@csrf_exempt
@require_POST
def agent_command_result(request, pk):
    credential, denied = _agent_gate(request)
    if denied:
        return denied
    data = _json_object(request)
    if credential is None or data is None:
        return JsonResponse({'error': 'Invalid request.'}, status=400)
    updated = RemoteCommand.objects.filter(pk=pk, hostname_key=credential.hostname_key, status=RemoteCommand.SENT).update(
        status=RemoteCommand.DONE if data.get('ok') is True else RemoteCommand.FAILED,
        detail=str(data.get('detail') or '')[:300], finished_at=timezone.now(),
    )
    return JsonResponse({'status': 'ok'} if updated else {'error': 'No such action.'}, status=200 if updated else 404)


@csrf_exempt
@require_POST
def agent_update(request):
    """Offer a machine the latest signed agent, and note which version it runs.

    The machine verifies the signature itself before using it.
    """
    credential, denied = _agent_gate(request)
    if denied:
        return denied
    if credential is None:
        return JsonResponse({'error': 'This machine is not enrolled.'}, status=403)
    data = _json_object(request) or {}
    version, failed = data.get('version'), data.get('failed', 0)
    if not all(type(v) is int and 0 <= v < 10 ** 9 for v in (version, failed)):
        return JsonResponse({'error': 'Invalid request.'}, status=400)
    AgentCredential.objects.filter(pk=credential.pk).update(agent_version=version, failed_version=failed or None)
    latest = release.current()
    if latest is None or latest['version'] <= max(version, failed):
        return JsonResponse({'update': None})
    return JsonResponse({'update': latest})


def _download_gate(request):
    if _download_authorized(request):
        return None
    user = getattr(request, 'user', None)
    if user and user.is_authenticated:
        return JsonResponse({'error': 'Your role does not allow this action.'}, status=403)
    if not _expected_agent_token():
        return JsonResponse({'error': 'Agent token is not configured on the server.'}, status=503)
    return JsonResponse({'error': 'Unauthorized.'}, status=401)


def _download_authorized(request):
    # Agents use the deployment token; people who install agents (Administrators
    # and Lab Assistants) may download with their session. See ROLE_ACCESS.md.
    if _agent_token_ok(request):
        return True
    user = getattr(request, 'user', None)
    return bool(user and user.is_authenticated and getattr(user, 'role', '') in ('Administrator', 'Lab Assistant'))


def _cap_list(value, max_items):
    return value[:max_items] if isinstance(value, list) else value


def system_status_api(request):
    """Legacy full telemetry dump for the whole estate: Administrators only.

    Includes logged-in users and process lists, so it is not open to every
    signed-in account. The UI uses /api/v1/monitoring/ instead.
    """
    user = getattr(request, 'user', None)
    if not (user and user.is_authenticated):
        return JsonResponse({'detail': 'Authentication credentials were not provided.'}, status=401)
    if getattr(user, 'role', '') != 'Administrator':
        return JsonResponse({'detail': 'Your role does not allow this action.'}, status=403)
    infos = [
        row.latest_info
        for row in SystemCurrent.objects.select_related('latest_info').order_by('hostname')
        if row.latest_info_id
    ]

    data = [
        {
            'hostname': info.hostname,
            'ip_address': info.ip_address,
            'system': info.system,
            'version': info.version,
            'release': info.release,
            'machine': info.machine,
            'processor': info.processor,
            'architecture': info.architecture,
            'cpu_physical_cores': info.cpu_physical_cores,
            'cpu_total_cores': info.cpu_total_cores,
            'cpu_max_freq': info.cpu_max_freq,
            'cpu_min_freq': info.cpu_min_freq,
            'cpu_current_freq': info.cpu_current_freq,
            'cpu_usage': info.cpu_usage,
            'cpu_load_avg': info.cpu_load_avg,
            'memory_total': info.memory_total,
            'memory_available': info.memory_available,
            'memory_used': info.memory_used,
            'memory_usage_percent': info.memory_usage_percent,
            'swap_total': info.swap_total,
            'swap_used': info.swap_used,
            'swap_usage_percent': info.swap_usage_percent,
            'disk_total': info.disk_total,
            'disk_used': info.disk_used,
            'disk_free': info.disk_free,
            'disk_usage_percent': info.disk_usage_percent,
            'disk_read_bytes': info.disk_read_bytes,
            'disk_write_bytes': info.disk_write_bytes,
            'bytes_sent': info.bytes_sent,
            'bytes_received': info.bytes_received,
            'top_processes': info.top_processes,
            'users_count': info.users_count,
            'logged_in_users': info.logged_in_users,
            'gpu_available': info.gpu_available,
            'gpu_stats': info.gpu_stats,
            'boot_time': info.boot_time,
            'uptime_seconds': info.uptime_seconds,
            'today_uptime_seconds': info.today_uptime_seconds,
            'today_uptime_formatted': info.today_uptime_formatted,
            'today_date': info.today_date,
            'timestamp': info.timestamp.isoformat(),
        }
        for info in infos
    ]
    return JsonResponse({'systems': data})


@csrf_exempt
@require_POST
def ingest_system_info(request):
    """Agent endpoint: receives hardware metrics POSTed by a monitored machine."""
    credential, denied = _agent_gate(request)
    if denied:
        return denied
    # Content-Length first: accessing request.body above Django's own
    # DATA_UPLOAD_MAX_MEMORY_SIZE would raise before our cap can respond.
    try:
        _content_length = int(request.META.get('CONTENT_LENGTH') or 0)
    except (TypeError, ValueError):
        _content_length = 0
    if _content_length > MAX_INGEST_BYTES or len(request.body or b'') > MAX_INGEST_BYTES:
        return JsonResponse({'error': 'Payload too large.'}, status=413)
    try:
        data = json.loads(request.body)
        if not isinstance(data, dict):
            return JsonResponse({'error': 'JSON object required.'}, status=400)

        def as_int(value):
            try:
                if value in (None, ''):
                    return None
                return int(value)
            except (TypeError, ValueError):
                return None

        def as_float(value):
            # "nan" and "inf" parse as floats but cannot be stored and shown (they broke the Machines page).
            try:
                if value in (None, ''):
                    return None
                number = float(value)
            except (TypeError, ValueError, OverflowError):
                return None
            return number if math.isfinite(number) and abs(number) < 1e15 else None

        def as_bool(value):
            if isinstance(value, bool):
                return value
            if value in (None, ''):
                return None
            text = str(value).strip().lower()
            if text in ('1', 'true', 'yes', 'y', 'on'):
                return True
            if text in ('0', 'false', 'no', 'n', 'off'):
                return False
            return None

        hostname = str(data.get('hostname') or '').strip()
        if not hostname or len(hostname) > 255:
            return JsonResponse({'error': 'hostname is required'}, status=400)
        denied = _wrong_machine(credential, hostname)
        if denied:
            return denied
        _rate_limit_key = f'ingest:{hostname.lower()}'
        if (cache.get(_rate_limit_key) or 0) >= 120:
            return JsonResponse({'error': 'Ingest rate limit exceeded.'}, status=429)
        cache.set(_rate_limit_key, (cache.get(_rate_limit_key) or 0) + 1, 60)
            
        boot_time = as_float(data.get('boot_time'))
        if boot_time is not None and not 0 < boot_time <= timezone.now().timestamp() + 300:
            boot_time = None   # not a real boot time (in the future, or nonsense)
        today_uptime_seconds = as_float(data.get('today_uptime_seconds'))
        today_uptime_formatted = data.get('today_uptime_formatted')
        today_date = data.get('today_date')
        
        # Calculate cumulative daily active uptime across all boot sessions recorded today
        from collections import defaultdict
        from django.utils import timezone
        now_dt = timezone.localtime()
        today_date_str = now_dt.strftime('%Y-%m-%d')
        midnight_dt = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
        midnight_ts = midnight_dt.timestamp()
        now_ts = now_dt.timestamp()

        # Bounded rescan (AUD-PERF-004): a day's heartbeats at 30s cadence is
        # at most ~2,880 rows; cap defensively at the newest 5,000.
        today_snaps = list(
            SystemInfo.objects.filter(
                hostname__iexact=hostname,
                timestamp__gte=midnight_dt,
            ).order_by('-timestamp')[:5000].values('boot_time', 'timestamp')
        )
        today_snaps.append({'boot_time': boot_time, 'timestamp': now_dt})

        from api_v1.views import _calculate_daily_uptime
        computed_today_uptime = _calculate_daily_uptime(today_snaps, midnight_ts)

        # Server-authoritative uptime (AUD-BUG-009): client values never raise the stored total.
        today_uptime_seconds = computed_today_uptime

        today_date = today_date or today_date_str
        acc_sec = int(today_uptime_seconds)
        h = acc_sec // 3600
        m = (acc_sec % 3600) // 60
        s = acc_sec % 60
        today_uptime_formatted = f"{h:02d}:{m:02d}:{s:02d}"

        info = SystemInfo.objects.create(
            hostname=hostname,
            ip_address=data.get('ip_address'),
            system=data.get('system'),
            version=data.get('version'),
            release=data.get('release'),
            machine=data.get('machine'),
            processor=data.get('processor'),
            architecture=data.get('architecture'),
            cpu_physical_cores=as_int(data.get('cpu_physical_cores')),
            cpu_total_cores=as_int(data.get('cpu_total_cores')),
            cpu_max_freq=as_float(data.get('cpu_max_freq')),
            cpu_min_freq=as_float(data.get('cpu_min_freq')),
            cpu_current_freq=as_float(data.get('cpu_current_freq')),
            cpu_usage=as_float(data.get('cpu_usage')),
            cpu_load_avg=_cap_list(data.get('cpu_load_avg'), 3),
            memory_total=as_float(data.get('memory_total')),
            memory_available=as_float(data.get('memory_available')),
            memory_used=as_float(data.get('memory_used')),
            memory_usage_percent=as_float(data.get('memory_usage_percent')),
            swap_total=as_float(data.get('swap_total')),
            swap_used=as_float(data.get('swap_used')),
            swap_usage_percent=as_float(data.get('swap_usage_percent')),
            disk_total=as_float(data.get('disk_total')),
            disk_used=as_float(data.get('disk_used')),
            disk_free=as_float(data.get('disk_free')),
            disk_usage_percent=as_float(data.get('disk_usage_percent')),
            disk_read_bytes=as_int(data.get('disk_read_bytes')),
            disk_write_bytes=as_int(data.get('disk_write_bytes')),
            bytes_sent=as_int(data.get('bytes_sent')),
            bytes_received=as_int(data.get('bytes_received')),
            top_processes=_cap_list(data.get('top_processes'), 20),
            users_count=as_int(data.get('users_count')),
            logged_in_users=str(data.get('logged_in_users') or '')[:4000] or None,
            gpu_available=as_bool(data.get('gpu_available')),
            gpu_stats=_cap_list(data.get('gpu_stats'), 10),
            boot_time=boot_time,
            uptime_seconds=as_float(data.get('uptime_seconds')),
            today_uptime_seconds=today_uptime_seconds,
            today_uptime_formatted=today_uptime_formatted,
            today_date=today_date,
        )

        SystemCurrent.objects.update_or_create(
            hostname_key=hostname.lower(),
            defaults={
                'hostname': hostname,
                'latest_info': info,
                'last_seen_at': info.timestamp,
                'health_state': SystemCurrent.STATE_ONLINE,
            },
        )

        # Keep API v1 monitoring endpoint fresh after each ingest.
        _bust_metrics_cache()

        # Auto-mark the matching System as active so the layout shows green
        set_reported_status([hostname], 'active')

        # Link or create System object for matching LayoutItem if unlinked
        unlinked_items = LayoutItem.objects.filter(name__iexact=hostname, item_type__in=SYSTEM_TYPES, system__isnull=True)
        for li in unlinked_items:
            System.objects.create(
                layout_item=li,
                host_name=li.name,
                status='active',
                updated_at=timezone.now()
            )

        # ── Auto-sweep stale hosts (config-driven timeout) ────────────────
        config = MonitoringConfig.get_config()
        stale_cutoff = info.timestamp - timedelta(minutes=config.offline_detection_threshold_minutes)
        stale_hostnames = list(
            SystemCurrent.objects
            .filter(last_seen_at__lt=stale_cutoff, health_state=SystemCurrent.STATE_ONLINE)
            .exclude(hostname_key=hostname.lower())
            .values_list('hostname', flat=True)
        )
        if stale_hostnames:
            SystemCurrent.objects.filter(
                last_seen_at__lt=stale_cutoff,
                health_state=SystemCurrent.STATE_ONLINE,
            ).exclude(hostname_key=hostname.lower()).update(health_state=SystemCurrent.STATE_OFFLINE)
            set_reported_status(stale_hostnames, 'inactive')

        # RAM alerts are evaluated at write time, not on GET reads (AUD-BUG-007).
        try:
            from api_v1.services.notifications import create_system_alert_if_needed
            create_system_alert_if_needed(hostname=info.hostname, memory_usage_percent=info.memory_usage_percent)
        except Exception:
            logger.exception('agent.alert.failed hostname=%s', hostname)

        # Sign-in and app history: only while the administrator has it switched on,
        # and only from machines that proved who they are.
        if credential and config.track_activity and data.get('activity') is not None:
            try:
                activity.record(hostname.lower(), data['activity'])
            except Exception:
                logger.exception('agent.activity.failed hostname=%s', hostname)

        return JsonResponse({'status': 'ok', 'debug': computed_today_uptime, 'settings': {
            'track_activity': bool(credential and config.track_activity),
            'remote_actions': bool(credential and config.remote_actions_enabled),
        }})
    except Exception:
        logger.exception('agent.ingest.failed')
        return JsonResponse({'error': 'Invalid payload.'}, status=400)


@csrf_exempt
@require_POST
def mark_system_offline(request):
    """Shutdown hook: immediately marks a machine as offline/inactive.

    Called by the agent (script.py --offline) when the PC shuts down.
    Expects JSON body: {"hostname": "<machine-hostname>"}
    """
    credential, denied = _agent_gate(request)
    if denied:
        return denied
    try:
        data = json.loads(request.body)
        if not isinstance(data, dict):
            return JsonResponse({'error': 'JSON object required.'}, status=400)
        hostname = str(data.get('hostname') or '').strip()
        if not hostname or len(hostname) > 255:
            return JsonResponse({'error': 'hostname is required'}, status=400)

        denied = _wrong_machine(credential, hostname)
        if denied:
            return denied
        hostname_key = hostname.lower()
        activity.close_all(hostname_key)
        updated = SystemCurrent.objects.filter(hostname_key=hostname_key).update(
            health_state=SystemCurrent.STATE_OFFLINE,
        )
        set_reported_status([hostname], 'inactive')
        _bust_metrics_cache()

        return JsonResponse({
            'status': 'ok',
            'hostname': hostname,
            'marked_offline': bool(updated),
        })
    except Exception:
        logger.exception('agent.offline.failed')
        return JsonResponse({'error': 'Invalid payload.'}, status=400)


def download_script(request):
    """Serve monitoring script API info or raw script for auto-updating."""
    denied = _download_gate(request)
    if denied:
        return denied
    import os
    file_path = os.path.join(os.path.dirname(__file__), 'script.py')
    if not os.path.exists(file_path):
        return JsonResponse({'error': 'script.py not found'}, status=404)

    is_raw = request.GET.get('format') == 'raw' or any(
        ua in (request.META.get('HTTP_USER_AGENT') or '').lower()
        for ua in ['python', 'curl', 'wget', 'powershell']
    )

    with open(file_path, 'r', encoding='utf-8-sig') as f:
        content = f.read().lstrip('\ufeff')

    if is_raw:
        return HttpResponse(content, content_type='text/plain; charset=utf-8')

    base_url = request.build_absolute_uri('/')[:-1]
    return JsonResponse({
        'status': 'success',
        'agent_name': 'NexusGrid Monitoring Agent',
        'filename': 'script.py',
        'backend_server': base_url,
        'ingest_url': f"{base_url}/api/ingest/",
        'raw_download_url': f"{base_url}/api/agent/script.py?format=raw",
        'supported_platforms': ['Windows', 'Linux'],
    }, json_dumps_params={'indent': 2})


AGENT_PACKAGE_FILES = ('script.py', 'launcher.py', 'install_windows.py', 'install_monitoring.bat',
                       'install_monitoring.sh', 'stop_monitoring.bat')


def download_agent_package(request):
    """Everything an installer needs, in one zip (single files could not make a working install)."""
    denied = _download_gate(request)
    if denied:
        return denied
    import io
    import os
    import zipfile

    folder = os.path.dirname(__file__)
    missing = [n for n in AGENT_PACKAGE_FILES if not os.path.exists(os.path.join(folder, n))]
    if missing:
        return JsonResponse({'error': f"Missing on the server: {', '.join(missing)}"}, status=404)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name in AGENT_PACKAGE_FILES:
            with open(os.path.join(folder, name), 'rb') as f:
                data = f.read()
            if name.endswith('.bat'):
                # cmd.exe misreads batch files without CRLF line endings.
                data = data.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
            zf.writestr(f'nexusgrid-agent/{name}', data)
    response = HttpResponse(buf.getvalue(), content_type='application/zip')
    response['Content-Disposition'] = 'attachment; filename="nexusgrid-agent.zip"'
    return response


def download_windows_installer(request):
    """API endpoint for Windows monitoring agent details & installer."""
    denied = _download_gate(request)
    if denied:
        return denied
    import os
    file_path = os.path.join(os.path.dirname(__file__), 'install_monitoring.bat')
    if not os.path.exists(file_path):
        return JsonResponse({'error': 'install_monitoring.bat not found'}, status=404)

    if request.GET.get('format') == 'raw':
        with open(file_path, 'r', encoding='utf-8') as f:
            # cmd.exe misreads batch files that do not use CRLF line endings.
            content = f.read().replace('\n', '\r\n')
        return HttpResponse(content, content_type='text/plain; charset=utf-8')

    base_url = request.build_absolute_uri('/')[:-1]
    return JsonResponse({
        'status': 'success',
        'os': 'Windows',
        'backend_server': base_url,
        'ingest_url': f"{base_url}/api/ingest/",
        'script_url': f"{base_url}/api/agent/script.py",
        'raw_download_url': f"{base_url}/api/agent/install/windows/?format=raw",
        'installer_filename': 'install_monitoring.bat',
        'install_command': 'cmd /c install_monitoring.bat',
        'auto_start_mechanism': 'Windows Task Scheduler (runs as SYSTEM)',
        'package_url': f"{base_url}/api/agent/package.zip",
        'instructions': 'Download package.zip, unzip it on the machine and run install_monitoring.bat as administrator.'
    }, json_dumps_params={'indent': 2})


def download_linux_installer(request):
    """API endpoint for Linux monitoring agent details & installer."""
    denied = _download_gate(request)
    if denied:
        return denied
    import os
    file_path = os.path.join(os.path.dirname(__file__), 'install_monitoring.sh')
    if not os.path.exists(file_path):
        return JsonResponse({'error': 'install_monitoring.sh not found'}, status=404)

    if request.GET.get('format') == 'raw':
        with open(file_path, 'r', encoding='utf-8') as f:
            return HttpResponse(f.read(), content_type='text/plain; charset=utf-8')

    base_url = request.build_absolute_uri('/')[:-1]
    return JsonResponse({
        'status': 'success',
        'os': 'Linux',
        'backend_server': base_url,
        'ingest_url': f"{base_url}/api/ingest/",
        'script_url': f"{base_url}/api/agent/script.py",
        'raw_download_url': f"{base_url}/api/agent/install/linux/?format=raw",
        'installer_filename': 'install_monitoring.sh',
        'install_command': 'sudo bash install_monitoring.sh',
        'auto_start_mechanism': 'systemd service',
        'package_url': f"{base_url}/api/agent/package.zip",
        'instructions': 'Download package.zip, unzip it on the machine and run: sudo bash install_monitoring.sh'
    }, json_dumps_params={'indent': 2})


