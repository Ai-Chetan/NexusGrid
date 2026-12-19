from django.urls import path
from . import views

urlpatterns = [
    path('system-status/', views.system_status_api, name='monitoring_system_status'),
    path('ingest/', views.ingest_system_info, name='monitoring_ingest'),
    path('agent/enroll/', views.enroll_agent, name='monitoring_agent_enroll'),
    path('agent/update/', views.agent_update, name='monitoring_agent_update'),
    path('agent/commands/', views.agent_commands, name='monitoring_agent_commands'),
    path('agent/commands/<int:pk>/result/', views.agent_command_result, name='monitoring_agent_command_result'),
    path('offline/', views.mark_system_offline, name='monitoring_mark_offline'),

    # Remote agent & installer API endpoints
    path('agent/script.py', views.download_script, name='monitoring_download_script'),
    path('agent/package.zip', views.download_agent_package, name='monitoring_download_package'),
    path('agent/install/windows/', views.download_windows_installer, name='monitoring_download_windows'),
    path('agent/install/linux/', views.download_linux_installer, name='monitoring_download_linux'),
]

# http://127.0.0.1:8000/api/ingest/