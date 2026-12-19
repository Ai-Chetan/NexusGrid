from rest_framework import serializers
from django.utils import timezone
from django.db.models import Q
from login_manager.models import User
from system_layout.models import LayoutItem, Lab, MaintenancePlan, System, LabAssignment, PrivilegesConfig, MonitoringConfig, SYSTEM_TYPES, ALLOWED_CHILDREN
from faults.models import FaultReport
from resources.models import EquipmentRequest, ResourceRequest
from monitoring.activity import ended_at as activity_ended_at
from monitoring.models import MachineActivity, RemoteCommand, SystemInfo
from api_v1.models import Notification


# ─── Auth ───────────────────────────────────────────────────────────────────

class UserSerializer(serializers.ModelSerializer):
    assigned_labs = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'role', 'is_staff', 'is_superuser', 'date_joined', 'last_login', 'can_run_actions', 'assigned_labs']
        read_only_fields = ['id', 'date_joined', 'last_login', 'is_staff', 'is_superuser']

    def get_assigned_labs(self, obj):
        if obj.role not in ('Lab Incharge', 'Lab Assistant'):
            return []
        # Use the prefetched assignments when the view provides them (no per-row query).
        prefetched = getattr(obj, '_prefetched_objects_cache', {}).get('lab_assignments')
        if prefetched is not None:
            today = timezone.now().date()
            return [
                a.lab.lab_name for a in prefetched
                if (not a.start_date or a.start_date <= today) and (not a.end_date or a.end_date >= today)
            ]
        return list(
            LabAssignment.get_active_labs_for_user(obj)
            .values_list('lab__lab_name', flat=True)
        )


class UserUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['role', 'email', 'can_run_actions']

    def validate(self, attrs):
        role = attrs.get('role', self.instance.role)
        if role != 'Lab Assistant':
            if attrs.get('can_run_actions'):
                raise serializers.ValidationError({'can_run_actions': 'Only Lab Assistants can be given this permission.'})
            attrs['can_run_actions'] = False
        return attrs


class NotificationSerializer(serializers.ModelSerializer):
    created_by_username = serializers.CharField(source='created_by.username', read_only=True, allow_null=True)

    class Meta:
        model = Notification
        fields = [
            'id', 'created_by', 'created_by_username', 'recipient',
            'message', 'related_to', 'related_id', 'target_url', 'is_read', 'created_at',
        ]
        read_only_fields = ['id', 'created_at', 'created_by', 'recipient']


class AdminNotificationCreateSerializer(serializers.Serializer):
    message = serializers.CharField(max_length=1000)
    recipient_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), required=False, allow_empty=False,
    )
    send_to_all = serializers.BooleanField(required=False, default=False)
    target_url = serializers.CharField(required=False, allow_blank=True, max_length=255)

    def validate(self, attrs):
        if not attrs.get('send_to_all') and not attrs.get('recipient_ids'):
            raise serializers.ValidationError('Provide recipient_ids or set send_to_all=true.')
        return attrs


# ─── Layout ─────────────────────────────────────────────────────────────────

class LayoutItemSerializer(serializers.ModelSerializer):
    status = serializers.SerializerMethodField()
    quick_info = serializers.SerializerMethodField()
    parent_name = serializers.SerializerMethodField()
    monitoring_status = serializers.SerializerMethodField()
    alert_status = serializers.SerializerMethodField()
    system_id = serializers.SerializerMethodField()
    unique_code = serializers.SerializerMethodField()
    lab_name = serializers.SerializerMethodField()

    class Meta:
        model = LayoutItem
        fields = [
            'id', 'name', 'item_type', 'parent', 'parent_name',
            'position_x', 'position_y', 'width', 'height',
            'created_at', 'updated_at', 'status', 'quick_info', 'monitoring_status', 'alert_status',
            'system_id', 'unique_code', 'lab_name',
        ]

    def _system(self, obj):
        return getattr(obj, 'system', None) if obj.item_type in SYSTEM_TYPES else None

    def get_system_id(self, obj):
        system = self._system(obj)
        return system.id if system else None

    def get_unique_code(self, obj):
        system = self._system(obj)
        return f'NGSYS-{system.id}' if system else None

    def get_lab_name(self, obj):
        if obj.item_type == 'room':
            lab = getattr(obj, 'lab', None)
            return lab.lab_name if lab else None
        system = self._system(obj)
        return system.lab.lab_name if system and system.lab_id else None

    def get_status(self, obj):
        if obj.item_type in SYSTEM_TYPES:
            system = getattr(obj, 'system', None)
            if system is not None:
                return system.status
            monitored = self.context.get('monitored_hostnames', set())
            if obj.name.lower() in monitored:
                return 'active'
            return 'inactive'
        return None

    def get_quick_info(self, obj):
        if obj.item_type == 'room':
            lab = getattr(obj, 'lab', None)
            return lab.get_quick_info() if lab else {}
        return None

    def get_parent_name(self, obj):
        if self._hide_parent(obj):
            return None
        return obj.parent.name if obj.parent else None

    def _hide_parent(self, obj):
        scope = self.context.get('scope')
        return scope is not None and not scope.is_admin and obj.item_type == 'room'

    def to_representation(self, obj):
        data = super().to_representation(obj)
        if self._hide_parent(obj):
            data['parent'] = None
        return data

    def get_monitoring_status(self, obj):
        if obj.item_type not in SYSTEM_TYPES:
            return None
        system = getattr(obj, 'system', None)
        if system is None or not system.host_name:
            return None
        monitored = self.context.get('monitored_hostnames', set())
        return 'online' if system.host_name.lower() in monitored else None

    def get_alert_status(self, obj):
        if obj.item_type not in SYSTEM_TYPES:
            return None

        active_fault_ids = self.context.get('active_fault_layout_ids', set())
        pending_resource_ids = self.context.get('pending_resource_layout_ids', set())

        # Frontend color priority: fault (red) > resource (blue) > monitoring (green) > grey.
        if obj.id in active_fault_ids:
            return 'fault_active'
        if obj.id in pending_resource_ids:
            return 'resource_pending'
        return None


class LayoutItemCreateSerializer(serializers.ModelSerializer):
    class Meta:
        model = LayoutItem
        fields = ['name', 'item_type', 'parent', 'position_x', 'position_y', 'width', 'height']

    def validate(self, attrs):
        parent = attrs.get('parent')
        parent_type = parent.item_type if parent else None
        allowed = ALLOWED_CHILDREN.get(parent_type)
        if allowed is None:
            raise serializers.ValidationError(
                {'parent': f"A {parent.get_item_type_display()} cannot contain child items."}
            )
        item_type = attrs.get('item_type')
        if item_type not in allowed:
            location = f"a {parent.get_item_type_display()}" if parent else "the root level"
            raise serializers.ValidationError(
                {'item_type': f"'{item_type}' is not allowed inside {location}. "
                              f"Allowed here: {', '.join(allowed)}."}
            )
        return attrs


class LayoutItemUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = LayoutItem
        fields = ['name', 'position_x', 'position_y', 'width', 'height']


class SystemSerializer(serializers.ModelSerializer):
    layout_item_name = serializers.CharField(source='layout_item.name', read_only=True)
    layout_item_type = serializers.CharField(source='layout_item.item_type', read_only=True)
    lab_name = serializers.CharField(source='lab.lab_name', read_only=True)
    updated_by_username = serializers.CharField(source='updated_by.username', read_only=True)

    class Meta:
        model = System
        fields = [
            'id', 'layout_item', 'layout_item_name', 'layout_item_type',
            'lab', 'lab_name', 'host_name', 'status', 'updated_at', 'updated_by_username',
        ]
        read_only_fields = ['id', 'layout_item', 'lab', 'updated_at']


class LabSerializer(serializers.ModelSerializer):
    layout_item_id = serializers.IntegerField(source='layout_item.id', read_only=True)
    layout_item_name = serializers.CharField(source='layout_item.name', read_only=True)
    floor_id = serializers.SerializerMethodField()
    parent_name = serializers.SerializerMethodField()
    building_name = serializers.SerializerMethodField()
    # Populated via Count('system', distinct=True) annotation in the view
    systems_count = serializers.IntegerField(read_only=True)
    current_incharge = serializers.SerializerMethodField()
    current_assistant = serializers.SerializerMethodField()
    staff = serializers.SerializerMethodField()

    class Meta:
        model = Lab
        fields = [
            'id', 'lab_name', 'lab_code', 'location', 'capacity', 'dimension',
            'quick_info',
            'layout_item_id', 'layout_item_name', 'floor_id', 'parent_name', 'building_name', 'systems_count',
            'current_incharge', 'current_assistant', 'staff',
        ]

    def get_floor_id(self, obj):
        try:
            return obj.layout_item.parent.id
        except AttributeError:
            return None

    def get_parent_name(self, obj):
        # layout_item__parent is already select_related in the view
        if obj.layout_item and obj.layout_item.parent:
            return obj.layout_item.parent.name
        return None

    def get_building_name(self, obj):
        # layout_item__parent__parent is select_related in the view
        try:
            return obj.layout_item.parent.parent.name
        except AttributeError:
            return None

    def get_systems_count(self, obj):
        # Fall back to a direct count only if annotation is absent (e.g. detail view)
        return getattr(obj, 'systems_count', None) or System.objects.filter(lab=obj).count()

    def _assignment_data(self, obj, role_type):
        """Return current active assignment for a role, using prefetch cache when available."""
        today = timezone.now().date()
        # Use prefetched queryset (no extra DB hit when prefetch_related is set in the view)
        for a in obj.assignments.all():
            if a.role_type != role_type:
                continue
            if a.start_date and a.start_date > today:
                continue
            if a.end_date and a.end_date < today:
                continue
            return {
                'assignment_id': a.id,
                'user_id': a.user_id,
                'username': a.user.username,
                'start_date': a.start_date,
                'end_date': a.end_date,
            }
        return None

    def get_staff(self, obj):
        """Every current and upcoming holder per role, and how many more each role can take.

        Upcoming assignments count toward the per-lab limit, so they are listed (they used to be hidden
        and assigning then failed for no visible reason)."""
        today = timezone.localdate()
        config = self.context.get('_privileges_config')
        if config is None:
            config = self.context['_privileges_config'] = PrivilegesConfig.get_config()
        out = {}
        for role_type, limit in ((LabAssignment.ROLE_INCHARGE, config.max_incharges_per_lab),
                                 (LabAssignment.ROLE_ASSISTANT, config.max_assistants_per_lab)):
            holders = [
                {'assignment_id': a.id, 'user_id': a.user_id, 'username': a.user.username,
                 'start_date': a.start_date, 'end_date': a.end_date,
                 'upcoming': bool(a.start_date and a.start_date > today)}
                for a in sorted(obj.assignments.all(), key=lambda a: (a.start_date or today, a.id))
                if a.role_type == role_type and not (a.end_date and a.end_date < today)
            ]
            out[role_type] = {'holders': holders, 'free': max(0, limit - len(holders))}
        return out

    def get_current_incharge(self, obj):
        return self._assignment_data(obj, LabAssignment.ROLE_INCHARGE)

    def get_current_assistant(self, obj):
        return self._assignment_data(obj, LabAssignment.ROLE_ASSISTANT)

    def to_representation(self, obj):
        data = super().to_representation(obj)
        scope = self.context.get('scope')
        if scope is not None and not scope.is_admin:
            # Lab staff see their own lab, not the floor/building ids around it
            # or who else is assigned where.
            for key in ('floor_id', 'parent_name', 'building_name', 'current_incharge', 'current_assistant', 'staff'):
                data.pop(key, None)
        return data


# ─── Lab Assignments & Privileges Config ────────────────────────────────────

class LabAssignmentSerializer(serializers.ModelSerializer):
    lab_name = serializers.CharField(source='lab.lab_name', read_only=True)
    username = serializers.CharField(source='user.username', read_only=True)
    user_email = serializers.CharField(source='user.email', read_only=True)
    assigned_by_username = serializers.CharField(source='assigned_by.username', read_only=True)
    is_active = serializers.BooleanField(read_only=True)

    class Meta:
        model = LabAssignment
        fields = [
            'id', 'lab', 'lab_name', 'user', 'username', 'user_email',
            'role_type', 'assigned_by', 'assigned_by_username',
            'assigned_at', 'start_date', 'end_date', 'is_active',
        ]
        read_only_fields = ['id', 'assigned_at', 'assigned_by']


class LabAssignmentCreateSerializer(serializers.ModelSerializer):
    class Meta:
        model = LabAssignment
        fields = ['lab', 'user', 'role_type', 'start_date', 'end_date']


class PrivilegesConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = PrivilegesConfig
        fields = [
            'max_labs_per_incharge', 'max_labs_per_assistant',
            'max_incharges_per_lab', 'max_assistants_per_lab',
        ]
        extra_kwargs = {f: {'min_value': 1, 'max_value': 50} for f in fields}


class MonitoringConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = MonitoringConfig
        fields = ['heartbeat_interval_minutes', 'offline_detection_threshold_minutes', 'max_log_retention_days',
                  'track_activity', 'activity_retention_days', 'remote_actions_enabled', 'updated_at']
        read_only_fields = ['updated_at']
        # Bounded so a typo cannot stop monitoring (a huge threshold overflowed date arithmetic).
        extra_kwargs = {
            'heartbeat_interval_minutes': {'min_value': 1, 'max_value': 60},
            'offline_detection_threshold_minutes': {'min_value': 2, 'max_value': 1440},
            'max_log_retention_days': {'min_value': 7, 'max_value': 3650},
            'activity_retention_days': {'min_value': 1, 'max_value': 365},
        }


class LabUpdateSerializer(serializers.ModelSerializer):
    """Lab details only. Staff are changed through lab assignments."""

    class Meta:
        model = Lab
        fields = ['lab_name', 'lab_code', 'location', 'capacity', 'dimension', 'quick_info']


# ─── Faults ─────────────────────────────────────────────────────────────────

def user_lab_names(user_ids):
    """{user_id: [lab name, ...]} of the labs each user is currently assigned to."""
    names = {}
    rows = (LabAssignment.active_qs().filter(user_id__in=user_ids)
            .order_by('lab__lab_name').values_list('user_id', 'lab__lab_name').distinct())
    for user_id, lab_name in rows:
        names.setdefault(user_id, []).append(lab_name)
    return names


def lab_assistant_names(lab_ids):
    """{lab_id: [username, ...]} of the currently active assistants of each lab."""
    names = {}
    rows = (LabAssignment.active_qs()
            .filter(lab_id__in=[i for i in lab_ids if i], role_type=LabAssignment.ROLE_ASSISTANT)
            .order_by('user__username').values_list('lab_id', 'user__username'))
    for lab_id, username in rows:
        names.setdefault(lab_id, []).append(username)
    return names


class FaultReportSerializer(serializers.ModelSerializer):
    system_host_name = serializers.CharField(source='system_name.host_name', read_only=True)
    system_item_id = serializers.IntegerField(source='system_name.layout_item_id', read_only=True, allow_null=True)
    lab_name = serializers.CharField(source='system_name.lab.lab_name', read_only=True, allow_null=True)
    reported_by_username = serializers.CharField(source='reported_by.username', read_only=True)
    # Nest resolution data to keep frontend response shape identical
    resolved = serializers.SerializerMethodField()
    feedback = serializers.SerializerMethodField()
    assigned_to = serializers.SerializerMethodField()

    class Meta:
        model = FaultReport
        fields = [
            'fault_id', 'system_name', 'system_host_name', 'system_item_id', 'lab_name',
            'reported_by', 'reported_by_username', 'fault_type',
            'risk_factor', 'description', 'status', 'reported_at', 'resolved', 'feedback', 'assigned_to',
        ]
        read_only_fields = ['fault_id', 'reported_at', 'reported_by']

    def get_resolved(self, obj):
        if obj.status == 'resolved' and obj.resolved_at:
            return {
                'resolution_summary': obj.resolution_summary,
                'resolved_by_username': obj.resolved_by.username if obj.resolved_by_id else None,
                'resolved_at': obj.resolved_at.isoformat(),
            }
        return None

    def get_assigned_to(self, obj):
        """Usernames of the lab's current assistants; [] when the lab has none (or the machine has no lab)."""
        lab_id = obj.system_name.lab_id if obj.system_name_id else None
        if not lab_id:
            return []
        assistants = self.context.get('lab_assistants')
        if assistants is None:
            assistants = lab_assistant_names([lab_id])
        return assistants.get(lab_id, [])

    def get_feedback(self, obj):
        fb = getattr(obj, 'feedback', None)
        # A rating belongs to the fix it was given for: once the fault is reopened (or fixed again
        # later) the old rating stays in the assistant's record but is not shown as this fix's.
        if fb is None or obj.status != 'resolved' or (obj.resolved_at and fb.updated_at < obj.resolved_at):
            return None
        return {
            'rating': fb.rating,
            'comment': fb.comment,
            'is_complaint': fb.is_complaint,
            'staff_username': fb.staff.username,
            'updated_at': fb.updated_at.isoformat(),
        }


class MaintenancePlanInputSerializer(serializers.ModelSerializer):
    class Meta:
        model = MaintenancePlan
        fields = ['lab', 'title', 'checklist', 'frequency_days', 'start_date', 'is_active']
        extra_kwargs = {'frequency_days': {'min_value': 1, 'max_value': 365}}

    def validate_title(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError('Give the check a name.')
        return value


class ResolutionFeedbackSerializer(serializers.Serializer):
    rating = serializers.IntegerField(min_value=1, max_value=5)
    comment = serializers.CharField(required=False, allow_blank=True, default='', max_length=2000)
    is_complaint = serializers.BooleanField(required=False, default=False)

    def validate(self, attrs):
        attrs['comment'] = attrs['comment'].strip()
        if attrs['is_complaint'] and not attrs['comment']:
            raise serializers.ValidationError({'comment': 'Say what was wrong with the fix.'})
        return attrs


class FaultReportCreateSerializer(serializers.ModelSerializer):
    # PK-related field: unknown ids are a validation error (400), never a 500.
    system_id = serializers.PrimaryKeyRelatedField(
        queryset=System.objects.all(), source='system_name', write_only=True,
    )

    class Meta:
        model = FaultReport
        fields = ['system_id', 'fault_type', 'risk_factor', 'description']

    def create(self, validated_data):
        return FaultReport.objects.create(
            reported_by=self.context['request'].user,
            **validated_data,
        )


class FaultStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=FaultReport.STATUS_CHOICES)
    resolution_summary = serializers.CharField(required=False, allow_blank=True)


# ─── Resources ───────────────────────────────────────────────────────────────

class ResourceRequestSerializer(serializers.ModelSerializer):
    system_host_name = serializers.CharField(source='system_name.host_name', read_only=True)
    system_item_id = serializers.IntegerField(source='system_name.layout_item_id', read_only=True, allow_null=True)
    lab_name = serializers.CharField(source='system_name.lab.lab_name', read_only=True, allow_null=True)
    requested_by_username = serializers.CharField(source='requested_by.username', read_only=True)
    # Nest provision data to keep frontend response shape identical
    provided = serializers.SerializerMethodField()
    forwarded = serializers.SerializerMethodField()

    line_total = serializers.SerializerMethodField()

    class Meta:
        model = ResourceRequest
        fields = [
            'resource_id', 'system_name', 'system_host_name', 'system_item_id', 'lab_name',
            'requested_by', 'requested_by_username',
            'resource_name', 'description', 'quantity', 'cost', 'line_total',
            'status', 'requested_at', 'provided', 'forwarded',
        ]
        read_only_fields = ['resource_id', 'requested_at', 'requested_by']

    def get_forwarded(self, obj):
        """Set when the decision is with the administrators."""
        if not obj.forwarded_at:
            return None
        return {
            'by_username': obj.forwarded_by.username if obj.forwarded_by_id else None,
            'at': obj.forwarded_at.isoformat(),
            'note': obj.forward_note,
        }

    def get_line_total(self, obj):
        return float(obj.cost * obj.quantity)

    def get_provided(self, obj):
        if obj.status == 'Fulfilled' and obj.provided_at:
            return {
                'provision_summary': obj.provision_summary,
                'provided_by_username': obj.provided_by.username if obj.provided_by_id else None,
                'provided_at': obj.provided_at.isoformat(),
            }
        return None


class ResourceCreateSerializer(serializers.ModelSerializer):
    system_id = serializers.PrimaryKeyRelatedField(
        queryset=System.objects.all(), source='system_name', write_only=True,
    )
    quantity = serializers.IntegerField(min_value=1, max_value=100000, required=False, default=1)

    class Meta:
        model = ResourceRequest
        fields = ['system_id', 'resource_name', 'description', 'quantity', 'cost']
        extra_kwargs = {'cost': {'min_value': 0}}

    def create(self, validated_data):
        return ResourceRequest.objects.create(
            requested_by=self.context['request'].user,
            **validated_data,
        )


class ResourceStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=ResourceRequest.STATUS_CHOICES)
    provision_summary = serializers.CharField(required=False, allow_blank=True)
    cost = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True, min_value=0)
    quantity = serializers.IntegerField(required=False, min_value=1, max_value=100000)


class ResourceForwardSerializer(serializers.Serializer):
    note = serializers.CharField(required=False, allow_blank=True, default='', max_length=2000)


# ─── Equipment for staff ─────────────────────────────────────────────────────

class EquipmentRequestSerializer(serializers.ModelSerializer):
    requested_by_username = serializers.CharField(source='requested_by.username', read_only=True)
    requested_by_role = serializers.CharField(source='requested_by.role', read_only=True)
    labs = serializers.SerializerMethodField()
    updated_by_username = serializers.CharField(source='updated_by.username', read_only=True, allow_null=True, default=None)
    line_total = serializers.SerializerMethodField()

    class Meta:
        model = EquipmentRequest
        fields = [
            'id', 'requested_by', 'requested_by_username', 'requested_by_role', 'labs',
            'category', 'item_name', 'title', 'quantity', 'cost', 'line_total', 'reason', 'job_domain', 'job_details',
            'configuration', 'brand', 'reference_url', 'status', 'requested_at',
            'admin_note', 'updated_by_username', 'status_changed_at',
        ]
        read_only_fields = fields

    def get_line_total(self, obj):
        return float(obj.cost * obj.quantity)

    def get_labs(self, obj):
        labs = self.context.get('user_labs')
        if labs is None:
            labs = user_lab_names([obj.requested_by_id])
        return labs.get(obj.requested_by_id, [])


class EquipmentInputSerializer(serializers.ModelSerializer):
    """What the requester fills in (create, and edit while pending)."""

    class Meta:
        model = EquipmentRequest
        fields = [
            'category', 'item_name', 'quantity', 'cost', 'reason', 'job_domain', 'job_details',
            'configuration', 'brand', 'reference_url',
        ]
        extra_kwargs = {'quantity': {'min_value': 1, 'max_value': 1000}, 'cost': {'min_value': 0}}

    def validate(self, attrs):
        def current(name):
            return attrs.get(name, getattr(self.instance, name, ''))

        if current('category') in ('Component', 'Other') and not current('item_name'):
            raise serializers.ValidationError({'item_name': 'Say which item you need.'})
        return attrs


class EquipmentStatusSerializer(serializers.Serializer):
    ids = serializers.ListField(child=serializers.IntegerField(min_value=1), min_length=1, max_length=500)
    status = serializers.ChoiceField(choices=EquipmentRequest.STATUS_CHOICES)
    note = serializers.CharField(required=False, allow_blank=True, default='', max_length=2000)
    # {request id: unit cost}; requests left out keep the cost they have.
    costs = serializers.DictField(
        child=serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0), required=False, default=dict)

    def validate(self, attrs):
        if not set(attrs['costs']) <= {str(i) for i in attrs['ids']}:
            raise serializers.ValidationError({'costs': 'Costs may only be given for the requests being updated.'})
        if attrs['status'] == 'Rejected' and not attrs['note']:
            raise serializers.ValidationError({'note': 'Tell the requester why it was rejected.'})
        return attrs


# ─── Monitoring ──────────────────────────────────────────────────────────────

class SystemInfoSerializer(serializers.ModelSerializer):
    class Meta:
        model = SystemInfo
        fields = [
            'id',
            'hostname', 'ip_address', 'system', 'version', 'release', 'machine',
            'processor', 'architecture', 'cpu_physical_cores', 'cpu_total_cores',
            'cpu_max_freq', 'cpu_min_freq', 'cpu_current_freq', 'cpu_usage', 'cpu_load_avg',
            'memory_total', 'memory_available', 'memory_used', 'memory_usage_percent',
            'swap_total', 'swap_used', 'swap_usage_percent',
            'disk_total', 'disk_used', 'disk_free', 'disk_usage_percent',
            'disk_read_bytes', 'disk_write_bytes',
            'bytes_sent', 'bytes_received', 'top_processes',
            'users_count', 'logged_in_users', 'gpu_available', 'gpu_stats',
            'boot_time', 'uptime_seconds', 
            'today_uptime_seconds', 'today_uptime_formatted', 'today_date',
            'timestamp'
        ]


class SystemInfoSummarySerializer(SystemInfoSerializer):
    """Current health without the process list or who is logged in."""

    class Meta(SystemInfoSerializer.Meta):
        fields = [f for f in SystemInfoSerializer.Meta.fields
                  if f not in ('top_processes', 'logged_in_users', 'users_count')]


class MachineActivitySerializer(serializers.ModelSerializer):
    ended_at = serializers.SerializerMethodField()

    class Meta:
        model = MachineActivity
        fields = ['id', 'username', 'app_name', 'started_at', 'ended_at']

    def get_ended_at(self, obj):
        return activity_ended_at(obj)


class RemoteCommandSerializer(serializers.ModelSerializer):
    action_label = serializers.CharField(source='get_action_display', read_only=True)
    status = serializers.CharField(source='outcome', read_only=True)
    item_id = serializers.IntegerField(source='system.layout_item_id', read_only=True, default=None)

    class Meta:
        model = RemoteCommand
        fields = ['id', 'batch', 'hostname', 'item_id', 'action', 'action_label', 'message', 'requested_by_name',
                  'created_at', 'status', 'detail']


class RemoteActionInputSerializer(serializers.Serializer):
    """Either system_ids or lab_id. There is no free-form command, by design."""
    action = serializers.ChoiceField(choices=RemoteCommand.ACTION_CHOICES)
    message = serializers.CharField(max_length=300, required=False, allow_blank=True, default='')
    system_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), required=False, allow_empty=False, max_length=300)
    lab_id = serializers.IntegerField(required=False, min_value=1)

    def validate_message(self, value):
        return ' '.join(''.join(c if c.isprintable() else ' ' for c in value).split())

    def validate(self, attrs):
        if ('system_ids' in attrs) == ('lab_id' in attrs):
            raise serializers.ValidationError('Give either system_ids or lab_id.')
        if attrs['action'] == 'message' and not attrs['message']:
            raise serializers.ValidationError({'message': 'Write the message to show.'})
        return attrs


class LabAssignmentInputSerializer(serializers.Serializer):
    """One lab assignment given while creating an account."""
    lab = serializers.PrimaryKeyRelatedField(queryset=Lab.objects.all())
    role_type = serializers.ChoiceField(choices=LabAssignment.ROLE_CHOICES)
    start_date = serializers.DateField(required=False, allow_null=True)
    end_date = serializers.DateField(required=False, allow_null=True)
