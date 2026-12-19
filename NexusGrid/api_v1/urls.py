from django.urls import path

from . import views

urlpatterns = [
    path('csrf/', views.get_csrf_token, name='api-csrf-token'),
    path('contact/', views.ContactView.as_view(), name='api-contact'),

    # Auth (accounts are created by administrators only; there is no signup)
    path('auth/login/', views.LoginView.as_view(), name='api-login'),
    path('auth/logout/', views.LogoutView.as_view(), name='api-logout'),
    path('auth/me/', views.MeView.as_view(), name='api-me'),
    path('auth/forgot-password/', views.ForgotPasswordRequestView.as_view(), name='api-forgot-password'),
    path('auth/forgot-password-verify/', views.ForgotPasswordVerifyView.as_view(), name='api-forgot-password-verify'),

    # Home (role-specific) and notifications
    path('home/', views.HomeView.as_view(), name='api-home'),
    path('notifications/', views.NotificationListView.as_view(), name='api-notifications-list'),
    path('notifications/<int:pk>/', views.NotificationDetailView.as_view(), name='api-notification-detail'),
    path('notifications/mark-read-all/', views.NotificationMarkAllReadView.as_view(), name='api-notification-mark-all-read'),

    # Layout
    path('layout/view/', views.LayoutViewView.as_view(), name='api-layout-view'),
    path('layout/items/', views.LayoutItemsView.as_view(), name='api-layout-items'),
    path('layout/items/bulk/', views.LayoutBulkView.as_view(), name='api-layout-items-bulk'),
    path('layout/items/impact/', views.LayoutDeleteImpactView.as_view(), name='api-layout-items-impact'),
    path('layout/items/<int:pk>/', views.LayoutItemDetailView.as_view(), name='api-layout-item-detail'),
    path('layout/breadcrumb/<int:pk>/', views.LayoutBreadcrumbView.as_view(), name='api-layout-breadcrumb'),

    # Systems
    path('layout/systems/', views.SystemsListView.as_view(), name='api-systems-list'),
    path('layout/systems/lookup/', views.SystemLookupView.as_view(), name='api-systems-lookup'),
    path('layout/systems/<int:pk>/', views.SystemDetailView.as_view(), name='api-system-detail'),

    # Labs
    path('layout/labs/', views.LabListView.as_view(), name='api-labs-list'),
    path('layout/labs/<int:pk>/', views.LabDetailView.as_view(), name='api-lab-detail'),

    # Faults
    path('faults/', views.FaultListView.as_view(), name='api-faults-list'),
    path('faults/<int:pk>/', views.FaultDetailView.as_view(), name='api-fault-detail'),
    path('faults/<int:pk>/feedback/', views.FaultFeedbackView.as_view(), name='api-fault-feedback'),

    # Resource requests
    path('resources/', views.ResourceListView.as_view(), name='api-resources-list'),
    path('resources/<int:pk>/', views.ResourceDetailView.as_view(), name='api-resource-detail'),
    path('resources/<int:pk>/forward/', views.ResourceForwardView.as_view(), name='api-resource-forward'),

    # Equipment staff ask for themselves (laptop, desktop, component)
    path('equipment/', views.EquipmentListView.as_view(), name='api-equipment-list'),
    path('equipment/status/', views.EquipmentStatusView.as_view(), name='api-equipment-status'),
    path('equipment/<int:pk>/', views.EquipmentDetailView.as_view(), name='api-equipment-detail'),

    # Scheduled maintenance
    path('maintenance/plans/', views.MaintenancePlanListView.as_view(), name='api-maintenance-plans'),
    path('maintenance/plans/<int:pk>/', views.MaintenancePlanDetailView.as_view(), name='api-maintenance-plan-detail'),
    path('maintenance/plans/<int:pk>/complete/', views.MaintenanceCompleteView.as_view(), name='api-maintenance-complete'),

    # Reports
    path('reports/', views.ReportsView.as_view(), name='api-reports'),
    path('reports/details/', views.ReportsDetailView.as_view(), name='api-reports-details'),
    path('reports/maintenance-summary/', views.MaintenanceSummaryView.as_view(), name='api-reports-maintenance-summary'),
    path('reports/replacement-costs/', views.ReplacementCostReportView.as_view(), name='api-reports-replacement-costs'),
    path('reports/pc-status/', views.PcStatusOverviewView.as_view(), name='api-reports-pc-status'),

    # Admin oversight & budgeting
    path('admin/staff-activity/', views.AdminStaffActivityView.as_view(), name='api-admin-staff-activity'),
    path('reports/staff-performance/', views.StaffPerformanceView.as_view(), name='api-reports-staff-performance'),
    path('admin/task-sheet/', views.AdminTaskSheetView.as_view(), name='api-admin-task-sheet'),
    path('admin/budget-summary/', views.AdminBudgetSummaryView.as_view(), name='api-admin-budget-summary'),

    # Monitoring
    path('monitoring/', views.MonitoringView.as_view(), name='api-monitoring'),
    path('monitoring/history/', views.MonitoringHistoryView.as_view(), name='api-monitoring-history'),
    path('monitoring/uptime/', views.UptimeMonthlyView.as_view(), name='api-monitoring-uptime'),
    path('monitoring/analytics/yearly/', views.AnalyticsYearlyView.as_view(), name='api-analytics-yearly'),
    path('monitoring/analytics/monthly/', views.AnalyticsMonthlyView.as_view(), name='api-analytics-monthly'),
    path('monitoring/analytics/daily/', views.AnalyticsDailyView.as_view(), name='api-analytics-daily'),
    path('monitoring/analytics/intraday/', views.AnalyticsIntradayView.as_view(), name='api-analytics-intraday'),
    path('monitoring/activity/', views.MachineActivityView.as_view(), name='api-monitoring-activity'),
    path('monitoring/agent-reset/', views.AgentResetView.as_view(), name='api-agent-reset'),
    path('remote-actions/', views.RemoteActionView.as_view(), name='api-remote-actions'),
    path('monitoring/config/', views.MonitoringConfigView.as_view(), name='api-monitoring-config'),

    # People & assignments
    path('users/', views.UserListView.as_view(), name='api-users-list'),
    path('users/create/', views.AdminCreateUserView.as_view(), name='api-users-create'),
    path('users/<int:pk>/', views.UserDetailView.as_view(), name='api-user-detail'),
    path('privileges/stats/', views.UserPrivilegesStatsView.as_view(), name='api-privileges-stats'),
    path('privileges/assignments/', views.LabAssignmentListView.as_view(), name='api-lab-assignments'),
    path('privileges/assignments/<int:pk>/', views.LabAssignmentDetailView.as_view(), name='api-lab-assignment-detail'),
    path('privileges/config/', views.PrivilegesConfigView.as_view(), name='api-privileges-config'),

    # Profile (every account, including No Roles)
    path('profile/update/', views.ProfileUpdateView.as_view(), name='api-profile-update'),
    path('profile/delete/', views.DeleteAccountView.as_view(), name='api-profile-delete'),
]
