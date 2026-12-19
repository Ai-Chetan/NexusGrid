// ─── Roles & Users ────────────────────────────────────────────────────────────

/** The three working roles plus 'No Roles' (an account with no access yet). */
export type Role =
  | 'Administrator'
  | 'Lab Incharge'
  | 'Lab Assistant'
  | 'No Roles';

export interface User {
  id: number;
  username: string;
  email: string;
  role: Role;
  is_staff: boolean;
  is_superuser: boolean;
  date_joined: string;
  last_login: string | null;
  /** Lab Assistants: may run remote actions (admins always may). */
  can_run_actions: boolean;
  assigned_labs: string[];
}

/** A lab the signed-in user is actively assigned to (from /auth/me). */
export interface MyLab {
  id: number;
  name: string;
  room_id: number;
}

export interface MeResponse {
  user: User;
  labs: MyLab[];
}

// ─── Layout & Systems ─────────────────────────────────────────────────────────

export interface SimpleSystem {
  id: number;
  host_name: string;
  unique_code: string;
  layout_item_id: number | null;
  lab_name: string | null;
  lab_id: number | null;
  status: string | null;
}

export interface ListResponse<T> {
  count: number;
  results: T[];
}

export interface LayoutItem {
  id: number;
  name: string;
  item_type: string;
  parent: number | null;
  parent_name: string | null;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
  created_at: string;
  updated_at: string;
  status?: string | null;
  quick_info?: Record<string, unknown> | null;
  monitoring_status?: string | null;
  alert_status?: string | null;
  system_id?: number | null;
  unique_code?: string | null;
  lab_name?: string | null;
}

export interface BreadcrumbItem {
  id: number;
  name: string;
  item_type: string;
}

/** One child on the layout page (GET layout/view/). */
export interface LayoutChild {
  id: number;
  name: string;
  item_type: string;
  x: number;
  y: number;
  // devices
  status?: string | null;
  online?: boolean;
  alert?: 'fault' | 'request' | null;
  system_id?: number | null;
  code?: string | null;
  hub?: boolean;
  // containers
  child_count?: number;
  lab_id?: number;
  stats?: ContainerStats | null;
}

export type Health = 'good' | 'warn' | 'bad' | 'empty';

/** A lab inside a floor / building, for drawing it there. x, y: its place in Arrange. */
export interface RoomSummary {
  id: number;
  name: string;
  health: Health;
  devices: number;
  online: number;
  offline: number;
  broken: number;
  faults: number;
  requests: number;
  x: number;
  y: number;
  floor_id: number | null;
  floor_name: string | null;
}

/** Device health rolled up under a room / floor / building. */
export interface ContainerStats {
  devices: number;
  online: number;
  offline: number;
  broken: number;
  faults: number;
  critical: number;
  requests: number;
  health: Health;
  rooms: RoomSummary[];
}

export interface LayoutAssignment {
  id: number;
  user_id: number;
  username: string;
  role_type: 'incharge' | 'assistant';
  start_date: string | null;
  end_date: string | null;
}

export interface LayoutView {
  node: BreadcrumbItem | null;
  crumbs: BreadcrumbItem[];
  lab: {
    id: number;
    name: string;
    code: string | null;
    location: string | null;
    assignments?: LayoutAssignment[];
  } | null;
  children: LayoutChild[];
  can: { edit: boolean; child_types: string[]; assign: boolean };
}

export interface LayoutTreeNode {
  name: string;
  item_type: string;
  position_x?: number;
  position_y?: number;
  children?: LayoutTreeNode[];
}

export interface Lab {
  id: number;
  lab_name: string;
  lab_code: string | null;
  location: string | null;
  capacity: number | null;
  dimension: string | null;
  quick_info: Record<string, unknown>;
  layout_item_id: number | null;
  layout_item_name: string | null;
  floor_id?: number | null;
  parent_name?: string | null;
  building_name?: string | null;
  systems_count: number;
  current_incharge?: CurrentAssignment | null;
  current_assistant?: CurrentAssignment | null;
  /** Admins only: current and upcoming holders per role, and free places under the per-lab limit. */
  staff?: Record<'incharge' | 'assistant', { holders: (CurrentAssignment & { upcoming: boolean })[]; free: number }>;
}

// ─── Faults ───────────────────────────────────────────────────────────────────

export type FaultType = 'Hardware' | 'Software' | 'Network';

export type FaultStatus = 'unaddressed' | 'in-progress' | 'scheduled' | 'resolved' | 'ignored';

export interface FaultReport {
  fault_id: number;
  system_name: number;
  system_host_name: string;
  system_item_id: number | null;
  lab_name?: string;
  reported_by: number;
  reported_by_username: string;
  fault_type: FaultType;
  risk_factor: number;
  description: string;
  status: FaultStatus;
  reported_at: string;
  resolved?: {
    resolution_summary: string;
    resolved_by_username: string | null;
    resolved_at: string;
  } | null;
  feedback?: FaultFeedback | null;
  /** Current assistants of the fault's lab; empty when the lab has none. */
  assigned_to?: string[];
}

// ─── Scheduled maintenance ────────────────────────────────────────────────────

export interface MaintenanceVisit { performed_by: string; performed_on: string; notes: string }

export interface MaintenanceWindow {
  start: string;
  end: string;
  state: 'done' | 'missed' | 'open' | 'paused';
  visit: MaintenanceVisit | null;
}

export interface MaintenancePlan {
  id: number;
  lab_id: number;
  lab_name: string;
  title: string;
  checklist: string;
  frequency_days: number;
  start_date: string;
  is_active: boolean;
  /** Current assistant of the lab, if any. */
  assistant: string | null;
  /** Null until the plan's start date. */
  current: { start: string; end: string; days_left: number; done: boolean; visit: MaintenanceVisit | null } | null;
  /** Up to the last six windows, oldest first, ending with the current one. */
  recent: MaintenanceWindow[];
}

export interface MaintenancePlanInput {
  lab: number;
  title: string;
  checklist: string;
  frequency_days: number;
  start_date: string;
  is_active?: boolean;
}

/** The reporting Lab Incharge's rating of a fix (1-5); a complaint carries a reason. */
export interface FaultFeedback {
  rating: number;
  comment: string;
  is_complaint: boolean;
  staff_username: string;
  updated_at: string;
}

export interface FaultCreateRequest {
  system_id: number;
  fault_type: string;
  risk_factor?: number;
  description: string;
}

export interface FaultStatusUpdateRequest {
  status?: string;
  resolution_summary?: string;
  risk_factor?: number;
  description?: string;
  fault_type?: string;
}

export interface LayoutItemCreateRequest {
  name: string;
  item_type: string;
  parent?: number | null;
  position_x?: number;
  position_y?: number;
}

export interface LayoutItemUpdateRequest {
  name?: string;
  position_x?: number;
  position_y?: number;
}

export interface ResourceCreateRequest {
  system_id: number;
  resource_name: string;
  description: string;
  quantity?: number;
  cost?: number;
}

export interface ResourceStatusUpdateRequest {
  status?: string;
  provision_summary?: string;
  cost?: number | null;
  quantity?: number;
  resource_name?: string;
  description?: string;
}

export interface UserUpdateRequest {
  role?: string;
  can_run_actions?: boolean;
  email?: string;
}

export interface ContactRequest {
  name: string;
  email: string;
  subject: string;
  message: string;
}

// ─── Resource requests ────────────────────────────────────────────────────────

export type ResourceStatus = 'Pending' | 'Fulfilled' | 'Denied';

export type EquipmentCategory = 'Laptop' | 'Desktop' | 'Component' | 'Other';
export type EquipmentStatus = 'Pending' | 'Submitted' | 'Approved' | 'Rejected' | 'Issued';

/** What the requester fills in. */
export interface EquipmentInput {
  category: EquipmentCategory;
  item_name: string;
  quantity: number;
  /** Unit cost: approximate until issued, then final. The API sends a decimal string. */
  cost: string;
  reason: string;
  job_domain: string;
  job_details: string;
  configuration: string;
  brand: string;
  reference_url: string;
}

/** A desktop, laptop or component a staff member wants for official use. */
export interface EquipmentRequest extends EquipmentInput {
  id: number;
  requested_by: number;
  requested_by_username: string;
  requested_by_role: string;
  labs: string[];
  /** item_name, or the category when no item was named. */
  title: string;
  /** cost × quantity */
  line_total: number;
  status: EquipmentStatus;
  requested_at: string;
  admin_note: string;
  updated_by_username: string | null;
  status_changed_at: string | null;
}

export interface ResourceRequest {
  resource_id: number;
  system_name: number;
  system_host_name: string;
  system_item_id: number | null;
  lab_name?: string;
  requested_by: number;
  requested_by_username: string;
  resource_name: string;
  description: string;
  quantity: number;
  /** Unit cost: approximate until fulfilled, then final. The API sends a decimal string. */
  cost: string;
  line_total: number;
  status: ResourceStatus;
  requested_at: string;
  provided?: {
    provision_summary: string;
    provided_by_username: string | null;
    provided_at: string;
  } | null;
  /** Set when the decision is with the administrators. */
  forwarded: { by_username: string | null; at: string; note: string } | null;
}

// ─── Notifications ────────────────────────────────────────────────────────────

export type NotificationRelatedTo =
  | 'fault_report'
  | 'fault_status_update'
  | 'resource_request'
  | 'resource_status_update'
  | 'equipment_request'
  | 'equipment_status_update'
  | 'admin_message'
  | 'system_alert'
  | 'layout_change';

export interface NotificationItem {
  id: number;
  created_by: number | null;
  created_by_username: string | null;
  recipient: number;
  message: string;
  related_to: NotificationRelatedTo;
  related_id: number | null;
  target_url: string | null;
  is_read: boolean;
  created_at: string;
}

// ─── Pagination ───────────────────────────────────────────────────────────────

export interface PaginatedResponse<T> {
  count: number;
  page: number;
  page_size: number;
  total_pages: number;
  results: T[];
}

// ─── Lab Assignments & Privileges ─────────────────────────────────────────────

export interface CurrentAssignment {
  assignment_id: number;
  user_id: number;
  username: string;
  start_date: string | null;
  end_date: string | null;
}

export interface LabAssignment {
  id: number;
  lab: number;
  lab_name: string;
  user: number;
  username: string;
  user_email: string;
  role_type: 'incharge' | 'assistant';
  assigned_by: number | null;
  assigned_by_username: string | null;
  assigned_at: string;
  start_date: string | null;
  end_date: string | null;
  is_active: boolean;
}

export interface PrivilegesConfig {
  max_labs_per_incharge: number;
  max_labs_per_assistant: number;
  max_incharges_per_lab: number;
  max_assistants_per_lab: number;
}

export interface PrivilegesConfigUpdateRequest {
  max_labs_per_incharge?: number;
  max_labs_per_assistant?: number;
  max_incharges_per_lab?: number;
  max_assistants_per_lab?: number;
}

export interface MonitoringConfig {
  heartbeat_interval_minutes: number;
  offline_detection_threshold_minutes: number;
  max_log_retention_days: number;
  track_activity: boolean;
  activity_retention_days: number;
  remote_actions_enabled: boolean;
  updated_at: string;
}

export interface MonitoringConfigUpdateRequest {
  heartbeat_interval_minutes?: number;
  offline_detection_threshold_minutes?: number;
  max_log_retention_days?: number;
  track_activity?: boolean;
  activity_retention_days?: number;
  remote_actions_enabled?: boolean;
}

// ─── Monitoring ───────────────────────────────────────────────────────────────

export interface GpuStat {
  gpu_id: number;
  gpu_name: string;
  gpu_load_percent: number | null;
  gpu_memory_used: number;
  gpu_memory_total: number;
  gpu_memory_percent: number | null;
  gpu_temperature: number | null;
}

export interface SystemInfo {
  id: number;
  hostname: string;
  ip_address: string | null;
  system: string | null;
  version: string | null;
  release: string | null;
  machine: string | null;
  processor: string | null;
  architecture: string | null;
  cpu_physical_cores: number | null;
  cpu_total_cores: number | null;
  cpu_max_freq: number | null;
  cpu_min_freq: number | null;
  cpu_current_freq: number | null;
  cpu_usage: number | null;
  cpu_load_avg: unknown;
  memory_total: number | null;
  memory_available: number | null;
  memory_used: number | null;
  memory_usage_percent: number | null;
  swap_total: number | null;
  swap_used: number | null;
  swap_usage_percent: number | null;
  disk_total: number | null;
  disk_used: number | null;
  disk_free: number | null;
  disk_usage_percent: number | null;
  disk_read_bytes: number | null;
  disk_write_bytes: number | null;
  bytes_sent: number | null;
  bytes_received: number | null;
  /** Absent for Lab Incharge (not sent by the server). */
  top_processes?: unknown;
  users_count?: number | null;
  logged_in_users?: string | null;
  gpu_available?: boolean | null;
  gpu_stats?: GpuStat[] | null;
  boot_time: number | null;
  uptime_seconds: number | null;
  today_uptime_seconds: number | null;
  today_uptime_formatted: string | null;
  today_date: string | null;
  timestamp: string;
  health_state?: string | null;
  /** The machine has its own token (the current agent is installed). */
  agent_enrolled?: boolean;
  agent_version?: number | null;
  agent_state?: AgentState | null;
  can_run_actions?: boolean;
  activity_tracked?: boolean;
}

export interface MonitoringHistoryResponse {
  history: SystemInfo[];
}

/** The agent against the latest signed version. Null: the machine is not enrolled. */
export type AgentState = 'current' | 'waiting' | 'failed' | 'unknown';

/** One row of the Machines page (GET monitoring/). */
export interface MachineRow {
  hostname: string;
  state: 'online' | 'offline' | 'unknown';
  last_seen: string | null;
  lab_id: number | null;
  lab_name: string | null;
  item_id: number | null;
  system_id: number | null;
  accepts_actions: boolean;
  agent_state: AgentState | null;
  system_status: string | null;
  ip_address: string | null;
  cpu: number | null;
  ram: number | null;
  disk: number | null;
  gpu: number | null;
  uptime_today: number | null;
}

/** Who was signed in, or which app they ran. ended_at is null while it is still going on. */
export interface MachineActivityRow {
  id: number;
  username: string;
  app_name: string;
  started_at: string;
  ended_at: string | null;
}

export type RemoteActionKind = 'message' | 'lock' | 'logoff' | 'restart' | 'shutdown' | 'clear_temp';

export interface RemoteActionRow {
  id: number;
  batch: string;
  hostname: string;
  item_id: number | null;
  action: RemoteActionKind;
  action_label: string;
  message: string;
  requested_by_name: string;
  created_at: string;
  status: 'pending' | 'sent' | 'done' | 'failed' | 'expired' | 'no_reply';
  detail: string;
}

export interface RemoteActionResult {
  queued: number;
  skipped: { hostname: string; reason: string }[];
}

// ─── Home (role-specific) ─────────────────────────────────────────────────────

export type AttentionReason = 'no_assistant' | 'no_incharge' | 'critical_faults' | 'stale_work' | 'many_offline';

export interface LabHealth {
  id: number;
  name: string;
  code: string | null;
  room_id: number | null;
  location: string | null;
  systems: number;
  offline: number;
  non_functional: number;
  open_faults: number;
  stale_faults: number;
  critical_faults: number;
  pending_requests: number;
  stale_requests: number;
  has_incharge: boolean;
  has_assistant: boolean;
  attention: AttentionReason[];
}

export interface WorkFault {
  id: number;
  host: string;
  item_id: number | null;
  lab: string | null;
  lab_id: number | null;
  risk: number;
  status: FaultStatus;
  type: FaultType;
  summary: string;
  reported_at: string;
  age_days: number | null;
  reported_by: string;
  resolved_at: string | null;
}

export interface WorkRequest {
  id: number;
  host: string;
  item_id: number | null;
  lab: string | null;
  lab_id: number | null;
  name: string;
  quantity: number;
  cost: number;
  status: ResourceStatus;
  requested_at: string;
  age_days: number | null;
  requested_by: string;
  provided_at: string | null;
  with_admin: boolean;
}

export interface OfflineMachine {
  system_id: number;
  host: string;
  item_id: number | null;
  lab_id: number;
  lab: string | null;
  status: string | null;
  last_seen: string | null;
}

export interface AdminHome {
  role: 'Administrator';
  totals: {
    labs: number;
    labs_needing_attention: number;
    systems: number;
    offline: number;
    open_faults: number;
    pending_requests: number;
    /** Lab requests that are with the administrators (part of pending_requests). */
    forwarded_requests: number;
    equipment_pending: number;
    equipment_submitted: number;
  };
  labs_needing_attention: LabHealth[];
  stale_faults: WorkFault[];
  stale_requests: WorkRequest[];
  stale_fault_count?: number;
  stale_request_count?: number;
  unassigned_work: { faults: number; requests: number; labs_without_assistant: number };
  waiting_accounts: { count: number; recent: { id: number; username: string; date_joined: string }[] };
  spending: { this_month: number; last_month: number; pending_requests: number };
  stale_after_days: number;
}

export interface AssistantHome {
  role: 'Lab Assistant';
  labs: LabHealth[];
  faults: { count: number; items: WorkFault[] };
  requests: { count: number; items: WorkRequest[] };
  offline: { count: number; items: OfflineMachine[] };
  /** Scheduled checks not yet done this window, and how many close within 3 days. */
  maintenance: { open: number; due_soon: number };
  stale_after_days: number;
}

export interface InchargeHome {
  role: 'Lab Incharge';
  labs: LabHealth[];
  my_faults: WorkFault[];
  my_requests: WorkRequest[];
  stale_after_days: number;
}

export type HomePayload = AdminHome | AssistantHome | InchargeHome;

// ─── Reports ──────────────────────────────────────────────────────────────────

export interface ReportsData {
  fault_by_status: Record<string, number>;
  fault_by_type: Record<string, number>;
  resource_by_status: Record<string, number>;
  system_by_status: Record<string, number>;
  fault_monthly: { month: string; type: string; count: number }[];
  resource_monthly: { month: string; count: number }[];
  summary?: {
    total_systems: number;
    active_systems: number;
    inactive_systems: number;
    non_functional_systems: number;
    total_faults: number;
    open_faults: number;
    total_resources: number;
    pending_resources: number;
  };
}

export interface ReportsDetailSystem {
  id: number;
  host_name: string;
  status: string;
  lab_name: string;
  room_name: string;
  floor_name: string;
  building_name: string;
  updated_at: string;
}

export interface ReportsDetailFault {
  fault_id: number;
  reported_at: string;
  status: string;
  fault_type: string;
  risk_factor: number;
  system_name: string;
  lab_name: string;
  room_name: string;
  floor_name: string;
  building_name: string;
  reported_by: string;
  description: string;
  resolution_summary: string;
  resolved_at: string;
  resolved_by: string;
}

export interface ReportsDetailResource {
  resource_id: number;
  requested_at: string;
  status: string;
  resource_name: string;
  system_name: string;
  lab_name: string;
  room_name: string;
  floor_name: string;
  building_name: string;
  requested_by: string;
  description: string;
  provision_summary: string;
  provided_at: string;
  provided_by: string;
}

export interface ReportsDetailData {
  generated_at: string;
  systems: ReportsDetailSystem[];
  faults: ReportsDetailFault[];
  resources: ReportsDetailResource[];
  /** Most rows sent per list, and how many exist (more than the limit means the list was cut). */
  limit?: number;
  totals?: { systems: number; faults: number; resources: number };
}

// ─── Analytics drill-down ─────────────────────────────────────────────────────

export interface AnalyticsYearData {
  year: number;
  avg_daily_hours: number;
  active_days: number;
  total_hours: number;
}

export interface AnalyticsYearlyResponse {
  item_id: number;
  hostname: string;
  years: AnalyticsYearData[];
}

export interface AnalyticsMonthData {
  month: number;
  month_label: string;
  avg_daily_hours: number;
  active_days: number;
  total_hours: number;
}

export interface AnalyticsMonthlyResponse {
  item_id: number;
  hostname: string;
  year: number;
  months: AnalyticsMonthData[];
}

export interface AnalyticsDayData {
  day: number;
  date: string;
  total_hours: number;
  active: boolean;
  boot_sessions: number;
}

export interface AnalyticsDailyResponse {
  item_id: number;
  hostname: string;
  year: number;
  month: number;
  days: AnalyticsDayData[];
}

export interface AnalyticsIntradayBlock {
  start: number;
  end: number;
  boot_time: number;
}

export interface AnalyticsIntradayResponse {
  item_id: number;
  hostname: string;
  date: string;
  timeline: AnalyticsIntradayBlock[];
}
