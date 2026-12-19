import axios from 'axios';
import { getCSRFToken } from '@/utils/csrf';
import type {
  ContactRequest, FaultCreateRequest, FaultStatusUpdateRequest, HomePayload, Lab, LabAssignment,
  LayoutItemCreateRequest, LayoutItemUpdateRequest, LayoutTreeNode, LayoutView, ListResponse, MaintenancePlan,
  MachineActivityRow, MaintenancePlanInput, MeResponse, MonitoringConfigUpdateRequest, PaginatedResponse,
  RemoteActionKind, RemoteActionResult, RemoteActionRow,
  ResourceCreateRequest, ResourceStatusUpdateRequest, EquipmentInput, EquipmentStatus, SimpleSystem, UserUpdateRequest,
} from '@/types';

const configuredApiBase = import.meta.env.VITE_API_BASE_URL?.trim();
export const apiBaseURL = configuredApiBase
  ? configuredApiBase.replace(/\/+$/, '')
  : '/api/v1';

const apiClient = axios.create({
  baseURL: apiBaseURL,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
  timeout: 15_000,
});

apiClient.interceptors.request.use((config) => {
  const method = config.method?.toUpperCase() ?? '';
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrfToken = getCSRFToken();
    if (csrfToken) {
      config.headers['X-CSRFToken'] = csrfToken;
    }
  }
  return config;
});

apiClient.interceptors.response.use(
  (res) => res,
  (err) => {
    // Django REST answers 403 "Authentication credentials were not provided." when the session has
    // ended, so that counts as signed out too. Any other 403 may mean the role or labs changed:
    // re-read the account so the menus follow.
    const status = err.response?.status;
    const detail = String(err.response?.data?.detail ?? '');
    const isAuthCall = String(err.config?.url ?? '').includes('/auth/');
    if (status === 401 || (status === 403 && /credentials were not provided|not authenticated/i.test(detail))) {
      if (!isAuthCall) window.dispatchEvent(new Event('auth:unauthorized'));
    } else if (status === 403 && !isAuthCall) {
      window.dispatchEvent(new Event('auth:forbidden'));
    }
    return Promise.reject(err);
  },
);

/** Complete lists ({count, results}) — the server returns every row in scope. */
const list = <T>(url: string, params?: Record<string, unknown>) =>
  apiClient.get<ListResponse<T>>(url, { params }).then((r) => r.data.results);

// ─── Auth ─────────────────────────────────────────────────────────────────────
// Accounts are created by administrators; there is no signup call.
export const authApi = {
  me: () => apiClient.get<MeResponse>('/auth/me/'),
  login: (data: { username: string; password: string }) => apiClient.post<MeResponse>('/auth/login/', data),
  logout: () => apiClient.post('/auth/logout/'),
  forgotPasswordRequest: (data: { email: string }) => apiClient.post('/auth/forgot-password/', data),
  forgotPasswordVerify: (data: { otp: string; new_password: string; confirm_password: string }) =>
    apiClient.post('/auth/forgot-password-verify/', data),
};

// ─── Home & notifications ─────────────────────────────────────────────────────
export const maintenanceApi = {
  plans: () => apiClient.get<{ plans: MaintenancePlan[] }>('/maintenance/plans/').then((r) => r.data.plans),
  create: (data: MaintenancePlanInput) => apiClient.post<MaintenancePlan>('/maintenance/plans/', data),
  update: (id: number, data: Partial<MaintenancePlanInput>) => apiClient.patch<MaintenancePlan>(`/maintenance/plans/${id}/`, data),
  remove: (id: number) => apiClient.delete(`/maintenance/plans/${id}/`),
  complete: (id: number, notes: string) => apiClient.post<MaintenancePlan>(`/maintenance/plans/${id}/complete/`, { notes }),
};

export const homeApi = {
  get: () => apiClient.get<HomePayload>('/home/').then((r) => r.data),
};

export const notificationsApi = {
  list: (params?: { unread?: boolean; page?: number; page_size?: number }) =>
    apiClient.get('/notifications/', { params }),
  update: (id: number, data: { is_read: boolean }) => apiClient.patch(`/notifications/${id}/`, data),
  clear: (scope: 'all' | 'unread' | 'read' = 'all') => apiClient.delete('/notifications/', { params: { scope } }),
  markAllRead: () => apiClient.post('/notifications/mark-read-all/'),
  broadcast: (message: string) => apiClient.post('/notifications/', { message, send_to_all: true }),
};

// ─── Layout ───────────────────────────────────────────────────────────────────
export const layoutApi = {
  view: (parentId: number | null) =>
    apiClient.get<LayoutView>('/layout/view/', { params: parentId == null ? undefined : { parent_id: parentId } })
      .then((r) => r.data),
  getItem: (id: number) => apiClient.get(`/layout/items/${id}/`),
  createItem: (data: LayoutItemCreateRequest) => apiClient.post('/layout/items/', data),
  updateItem: (id: number, data: LayoutItemUpdateRequest) => apiClient.patch(`/layout/items/${id}/`, data),
  deleteItem: (id: number, force = false) =>
    apiClient.delete(`/layout/items/${id}/`, { params: force ? { force: 'true' } : undefined }),
  /** Quick build / paste: the whole tree is created in one transaction. */
  bulkCreate: (parent: number | null, items: LayoutTreeNode[]) =>
    apiClient.post<{ created: number; ids: number[] }>('/layout/items/bulk/', { parent, items }).then((r) => r.data),
  /** Save staged moves, renames and deletes in one transaction. */
  bulkSave: (updates: ({ id: number } & LayoutItemUpdateRequest)[], deletes: number[]) =>
    apiClient.patch('/layout/items/bulk/', { updates, deletes }).then((r) => r.data),
  getBreadcrumb: (id: number) => apiClient.get(`/layout/breadcrumb/${id}/`),
  /** What deleting these items would take with them, and whether this user may. */
  deleteImpact: (ids: number[]) => apiClient.get<{
    devices: number; labs: number; faults: number; requests: number; assignments: number; maintenance_plans: number;
    allowed: boolean; detail?: string;
  }>('/layout/items/impact/', { params: { ids: ids.join(',') } }).then((r) => r.data),
  getSystems: (params?: { lab_id?: number }) => list<SimpleSystem>('/layout/systems/', params),
  lookupSystem: (code: string) =>
    apiClient.get<SimpleSystem>('/layout/systems/lookup/', { params: { code } }).then((r) => r.data),
  updateSystemStatus: (systemId: number, status: string) => apiClient.patch(`/layout/systems/${systemId}/`, { status }),
  getItemMonitoring: (itemId: number) => apiClient.get('/monitoring/', { params: { item_id: itemId } }),
  getItemMonitoringHistory: (itemId: number, limit = 72) =>
    apiClient.get('/monitoring/history/', { params: { item_id: itemId, limit } }),
  getAnalyticsYearly: (itemId: number) => apiClient.get('/monitoring/analytics/yearly/', { params: { item_id: itemId } }),
  getAnalyticsMonthly: (itemId: number, year: number) =>
    apiClient.get('/monitoring/analytics/monthly/', { params: { item_id: itemId, year } }),
  getAnalyticsDaily: (itemId: number, year: number, month: number) =>
    apiClient.get('/monitoring/analytics/daily/', { params: { item_id: itemId, year, month } }),
  getAnalyticsIntraday: (itemId: number, date: string) =>
    apiClient.get('/monitoring/analytics/intraday/', { params: { item_id: itemId, date } }),
};

// ─── Faults & requests ────────────────────────────────────────────────────────
export const faultsApi = {
  list: (params?: Record<string, unknown>, signal?: AbortSignal) => apiClient.get('/faults/', { params, signal }),
  create: (data: FaultCreateRequest) => apiClient.post('/faults/', data),
  update: (id: number, data: FaultStatusUpdateRequest) => apiClient.patch(`/faults/${id}/`, data),
  delete: (id: number) => apiClient.delete(`/faults/${id}/`),
  rate: (id: number, data: { rating: number; comment?: string; is_complaint?: boolean }) =>
    apiClient.put(`/faults/${id}/feedback/`, data),
};

export const resourcesApi = {
  list: (params?: Record<string, unknown>, signal?: AbortSignal) => apiClient.get('/resources/', { params, signal }),
  create: (data: ResourceCreateRequest) => apiClient.post('/resources/', data),
  update: (id: number, data: ResourceStatusUpdateRequest) => apiClient.patch(`/resources/${id}/`, data),
  delete: (id: number) => apiClient.delete(`/resources/${id}/`),
  forward: (id: number, note: string) => apiClient.post(`/resources/${id}/forward/`, { note }),
};

export const equipmentApi = {
  list: (params?: Record<string, unknown>, signal?: AbortSignal) => apiClient.get('/equipment/', { params, signal }),
  create: (data: EquipmentInput) => apiClient.post('/equipment/', data),
  update: (id: number, data: EquipmentInput) => apiClient.patch(`/equipment/${id}/`, data),
  delete: (id: number) => apiClient.delete(`/equipment/${id}/`),
  /** costs: unit cost by request id; requests left out keep theirs. */
  setStatus: (ids: number[], status: EquipmentStatus, note: string, costs: Record<number, string>) =>
    apiClient.post('/equipment/status/', { ids, status, note, costs }),
};

// ─── Reports ──────────────────────────────────────────────────────────────────
export const reportsApi = {
  get: (params?: { building_id?: number; floor_id?: number; lab_id?: number; start_date?: string; end_date?: string }) =>
    apiClient.get('/reports/', { params }),
  details: (params?: { building_id?: number; floor_id?: number; lab_id?: number; start_date?: string; end_date?: string }) =>
    apiClient.get('/reports/details/', { params }),
  maintenanceSummary: (params?: { period?: 'weekly' | 'monthly'; start?: string; end?: string; user_id?: number; lab_id?: number }) =>
    apiClient.get('/reports/maintenance-summary/', { params }),
  replacementCosts: (params?: { start?: string; end?: string; status?: string }) =>
    apiClient.get('/reports/replacement-costs/', { params }),
  pcStatus: () => apiClient.get('/reports/pc-status/'),
};

export const adminApi = {
  staffActivity: (params?: { start?: string; end?: string }) => apiClient.get('/admin/staff-activity/', { params }),
  taskSheet: (params: { user_id: number; start: string; end: string }) => apiClient.get('/admin/task-sheet/', { params }),
  budgetSummary: (params?: { start?: string; end?: string }) => apiClient.get('/admin/budget-summary/', { params }),
  staffPerformance: (params?: { start?: string; end?: string }) => apiClient.get('/reports/staff-performance/', { params }),
};

// ─── Labs, monitoring ─────────────────────────────────────────────────────────
export const labsApi = {
  list: () => list<Lab>('/layout/labs/'),
};

export const monitoringApi = {
  machines: () => apiClient.get('/monitoring/').then((r) => r.data),
  getConfig: () => apiClient.get('/monitoring/config/'),
  updateConfig: (data: MonitoringConfigUpdateRequest) => apiClient.patch('/monitoring/config/', data),
  activity: (params: { item_id: number; kind: 'login' | 'app'; page: number; search?: string }) =>
    apiClient.get<PaginatedResponse<MachineActivityRow>>('/monitoring/activity/', { params }).then((r) => r.data),
  /** The agent installer folder as a zip (Administrators and Lab Assistants). */
  downloadAgentPackage: () => apiClient.get(`${apiBaseURL.replace(/\/v1$/, '')}/agent/package.zip`, { baseURL: '', responseType: 'blob', timeout: 60_000 })
    .then((r) => r.data as Blob),
  /** Lets the installer enrol this machine again. */
  resetAgent: (itemId: number) => apiClient.post('/monitoring/agent-reset/', { item_id: itemId }),
};

export const remoteActionsApi = {
  list: (params: { item_id?: number; page: number; search?: string }) =>
    apiClient.get<PaginatedResponse<RemoteActionRow>>('/remote-actions/', { params }).then((r) => r.data),
  run: (data: { action: RemoteActionKind; message: string; system_ids: number[] }) =>
    apiClient.post<RemoteActionResult>('/remote-actions/', data).then((r) => r.data),
};

// ─── People & assignments (admin) ─────────────────────────────────────────────
export interface NewAssignment {
  lab: number;
  role_type: 'incharge' | 'assistant';
  start_date?: string | null;
  end_date?: string | null;
}

export const usersApi = {
  list: (params?: { role?: string }) => apiClient.get('/users/', { params }),
  create: (data: { username: string; email: string; password: string; role: string; assignments?: NewAssignment[] }) =>
    apiClient.post('/users/create/', data),
  update: (id: number, data: UserUpdateRequest) => apiClient.patch(`/users/${id}/`, data),
  delete: (id: number) => apiClient.delete(`/users/${id}/`),
  privilegesStats: () => apiClient.get('/privileges/stats/'),
};

export const privilegesApi = {
  getAssignments: (params?: { lab_id?: number; user_id?: number }) => list<LabAssignment>('/privileges/assignments/', params),
  createAssignment: (data: NewAssignment & { user: number }) => apiClient.post('/privileges/assignments/', data),
  deleteAssignment: (id: number) => apiClient.delete(`/privileges/assignments/${id}/`),
  getConfig: () => apiClient.get('/privileges/config/'),
  updateConfig: (data: { max_labs_per_incharge?: number; max_labs_per_assistant?: number; max_incharges_per_lab?: number; max_assistants_per_lab?: number }) =>
    apiClient.patch('/privileges/config/', data),
};

// ─── Profile ──────────────────────────────────────────────────────────────────
export const profileApi = {
  update: (data: { action: 'change_username' | 'change_email' | 'change_password'; new_value: string; current_password: string }) =>
    apiClient.post<MeResponse>('/profile/update/', data),
  deleteAccount: (password: string) => apiClient.delete('/profile/delete/', { data: { password } }),
};

export const contactApi = {
  submit: (data: ContactRequest) => apiClient.post('/contact/', data),
};

/** Human-readable error from a DRF response. */
export function apiError(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (!data || typeof data !== 'object') return fallback;
  const obj = data as Record<string, unknown>;
  if (typeof obj.detail === 'string') return obj.detail;
  const first = Object.values(obj)[0];
  if (typeof first === 'string') return first;
  if (Array.isArray(first) && typeof first[0] === 'string') return first[0];
  return fallback;
}

export default apiClient;
