from django.contrib import admin
from .models import RemoteCommand, SystemInfo


@admin.register(SystemInfo)
class SystemInfoAdmin(admin.ModelAdmin):
    list_display = ('hostname', 'ip_address', 'cpu_usage', 'memory_usage_percent', 'disk_usage_percent', 'timestamp')
    list_filter = ('hostname',)
    readonly_fields = ('timestamp',)
    ordering = ('-timestamp',)


@admin.register(RemoteCommand)
class RemoteCommandAdmin(admin.ModelAdmin):
    """Read-only: this is the audit log."""
    list_display = ('created_at', 'hostname', 'action', 'requested_by_name', 'status', 'detail')
    list_filter = ('action', 'status')

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
