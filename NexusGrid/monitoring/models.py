from datetime import timedelta

from django.conf import settings
from django.db import models
from django.utils import timezone

class SystemInfo(models.Model):
    """Hardware/OS metrics snapshot sent by monitored machines."""
    # Basic System Information
    hostname = models.CharField(max_length=255, db_index=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    system = models.CharField(max_length=100, null=True, blank=True, help_text="OS name (Windows, Linux, etc.)")
    version = models.CharField(max_length=255, null=True, blank=True, help_text="OS version")
    release = models.CharField(max_length=100, null=True, blank=True, help_text="OS release")
    machine = models.CharField(max_length=100, null=True, blank=True, help_text="Machine type")
    processor = models.CharField(max_length=255, null=True, blank=True)
    architecture = models.CharField(max_length=50, null=True, blank=True, help_text="32bit/64bit")
    
    # CPU Information
    cpu_physical_cores = models.IntegerField(null=True, blank=True)
    cpu_total_cores = models.IntegerField(null=True, blank=True)
    cpu_max_freq = models.FloatField(null=True, blank=True, help_text="MHz")
    cpu_min_freq = models.FloatField(null=True, blank=True, help_text="MHz")
    cpu_current_freq = models.FloatField(null=True, blank=True, help_text="MHz")
    cpu_usage = models.FloatField(null=True, blank=True, help_text="Percentage 0-100")
    cpu_load_avg = models.JSONField(null=True, blank=True, help_text="System load average values")
    
    # Memory Information
    memory_total = models.FloatField(null=True, blank=True, help_text="GB")
    memory_available = models.FloatField(null=True, blank=True, help_text="GB")
    memory_used = models.FloatField(null=True, blank=True, help_text="GB")
    memory_usage_percent = models.FloatField(null=True, blank=True, help_text="Percentage 0-100")
    swap_total = models.FloatField(null=True, blank=True, help_text="GB")
    swap_used = models.FloatField(null=True, blank=True, help_text="GB")
    swap_usage_percent = models.FloatField(null=True, blank=True, help_text="Percentage 0-100")
    
    # Disk Information
    disk_total = models.FloatField(null=True, blank=True, help_text="GB")
    disk_used = models.FloatField(null=True, blank=True, help_text="GB")
    disk_free = models.FloatField(null=True, blank=True, help_text="GB")
    disk_usage_percent = models.FloatField(null=True, blank=True, help_text="Percentage 0-100")
    disk_read_bytes = models.BigIntegerField(null=True, blank=True)
    disk_write_bytes = models.BigIntegerField(null=True, blank=True)
    
    # Network Information
    bytes_sent = models.BigIntegerField(null=True, blank=True)
    bytes_received = models.BigIntegerField(null=True, blank=True)
    top_processes = models.JSONField(null=True, blank=True)
    
    # User Information
    users_count = models.IntegerField(null=True, blank=True)
    logged_in_users = models.TextField(null=True, blank=True)
    gpu_available = models.BooleanField(null=True, blank=True)
    gpu_stats = models.JSONField(null=True, blank=True)
    
    # Uptime
    boot_time = models.FloatField(null=True, blank=True, help_text="Unix timestamp of last system boot")
    uptime_seconds = models.FloatField(null=True, blank=True, help_text="Seconds since last boot at snapshot time")
    today_uptime_seconds = models.FloatField(null=True, blank=True, help_text="Total seconds the PC has been ON today")
    today_uptime_formatted = models.CharField(max_length=50, null=True, blank=True)
    today_date = models.CharField(max_length=20, null=True, blank=True)
    
    # Timestamp
    timestamp = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-timestamp']
        get_latest_by = 'timestamp'
        indexes = [
            models.Index(fields=['hostname', '-timestamp']),
        ]

    def __str__(self):
        return f"{self.hostname} @ {self.timestamp:%Y-%m-%d %H:%M:%S}"


class SystemCurrent(models.Model):
    """Latest-known snapshot pointer and health state for each host."""

    STATE_ONLINE = 'online'
    STATE_OFFLINE = 'offline'
    STATE_UNKNOWN = 'unknown'
    HEALTH_CHOICES = [
        (STATE_ONLINE, 'Online'),
        (STATE_OFFLINE, 'Offline'),
        (STATE_UNKNOWN, 'Unknown'),
    ]

    # Lower-cased, normalized key used for matching and unique lookups.
    hostname_key = models.CharField(max_length=255, unique=True, db_index=True)
    # Original host casing for display.
    hostname = models.CharField(max_length=255, db_index=True)
    latest_info = models.ForeignKey(
        SystemInfo,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='current_rows',
    )
    last_seen_at = models.DateTimeField(db_index=True)
    health_state = models.CharField(max_length=16, choices=HEALTH_CHOICES, default=STATE_UNKNOWN, db_index=True)

    class Meta:
        ordering = ['hostname']
        indexes = [
            models.Index(fields=['health_state', '-last_seen_at']),
        ]

    def __str__(self):
        return f"{self.hostname} ({self.health_state})"


class AgentCredential(models.Model):
    """One machine's own token. Only its hash is stored; the machine keeps the token."""

    hostname_key = models.CharField(max_length=255, unique=True)
    token_hash = models.CharField(max_length=64, unique=True)
    # What the machine said when it last asked for an update.
    agent_version = models.PositiveIntegerField(null=True, blank=True)
    failed_version = models.PositiveIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.hostname_key


class MachineActivity(models.Model):
    """One stretch of someone being signed in (login) or having an app running (app)."""

    LOGIN = 'login'
    APP = 'app'
    KIND_CHOICES = [(LOGIN, 'Signed in'), (APP, 'App running')]

    hostname_key = models.CharField(max_length=255)
    kind = models.CharField(max_length=8, choices=KIND_CHOICES)
    username = models.CharField(max_length=255)
    app_name = models.CharField(max_length=255, blank=True, default='')
    started_at = models.DateTimeField()
    last_seen_at = models.DateTimeField(db_index=True)
    ended_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-started_at', '-id']
        indexes = [models.Index(fields=['hostname_key', 'kind', '-started_at'], name='activity_host_kind_idx')]
        constraints = [
            models.UniqueConstraint(
                fields=['hostname_key', 'kind', 'username', 'app_name'],
                condition=models.Q(ended_at__isnull=True), name='activity_one_open_row',
            ),
        ]


class RemoteCommand(models.Model):
    """One action for one machine, and what became of it. Kept as the audit log."""

    ACTION_CHOICES = [
        ('message', 'Show a message'),
        ('lock', 'Lock the screen'),
        ('logoff', 'Log off'),
        ('restart', 'Restart'),
        ('shutdown', 'Shut down'),
        ('clear_temp', 'Clear temporary files'),
    ]
    PENDING, SENT, DONE, FAILED = 'pending', 'sent', 'done', 'failed'
    STATUS_CHOICES = [(PENDING, 'Waiting'), (SENT, 'Sent'), (DONE, 'Done'), (FAILED, 'Failed')]
    EXPIRES_AFTER = timedelta(minutes=5)      # an undelivered action is never run late
    REPLY_WITHIN = timedelta(minutes=10)

    batch = models.UUIDField(db_index=True)
    hostname_key = models.CharField(max_length=255)
    hostname = models.CharField(max_length=255)
    system = models.ForeignKey('system_layout.System', null=True, on_delete=models.SET_NULL, related_name='remote_commands')
    action = models.CharField(max_length=16, choices=ACTION_CHOICES)
    message = models.CharField(max_length=300, blank=True, default='')
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name='remote_commands')
    requested_by_name = models.CharField(max_length=150)     # survives account deletion
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    expires_at = models.DateTimeField()
    status = models.CharField(max_length=8, choices=STATUS_CHOICES, default=PENDING)
    sent_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    detail = models.CharField(max_length=300, blank=True, default='')

    class Meta:
        ordering = ['-id']
        indexes = [models.Index(fields=['hostname_key', 'status'], name='remotecmd_host_status_idx')]

    @property
    def outcome(self):
        """Status as people should read it: old unanswered rows are not still waiting."""
        now = timezone.now()
        if self.status == self.PENDING and now >= self.expires_at:
            return 'expired'
        if self.status == self.SENT and self.sent_at and now - self.sent_at > self.REPLY_WITHIN:
            return 'no_reply'
        return self.status
