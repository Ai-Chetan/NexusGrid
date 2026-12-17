/**
 * What each role can see and do in the UI. Mirrors Documentation/ROLE_ACCESS.md.
 * The server enforces the same rules; this only decides what to show.
 */
import type { Role, User } from '@/types';
import { useAuthStore } from '@/store/authStore';

export const WORKING_ROLES: Role[] = ['Administrator', 'Lab Incharge', 'Lab Assistant'];

export type PageKey =
  | 'home' | 'layout' | 'machine' | 'issues' | 'requests' | 'maintenance' | 'machines' | 'reports' | 'people' | 'settings' | 'profile';

export const PAGE_ROLES: Record<PageKey, Role[]> = {
  home: WORKING_ROLES,
  layout: WORKING_ROLES,
  machine: WORKING_ROLES,
  issues: WORKING_ROLES,
  requests: WORKING_ROLES,
  maintenance: WORKING_ROLES,
  machines: ['Administrator', 'Lab Assistant'],
  reports: ['Administrator', 'Lab Assistant'],
  people: ['Administrator'],
  settings: ['Administrator'],
  profile: ['Administrator', 'Lab Incharge', 'Lab Assistant', 'No Roles'],
};

export function canOpen(role: Role | undefined, page: PageKey): boolean {
  return !!role && PAGE_ROLES[page].includes(role);
}

export interface Abilities {
  role: Role;
  isAdmin: boolean;
  isAssistant: boolean;
  isIncharge: boolean;
  hasAccess: boolean;
  /** Raise issues and requests (lab staff only; admins decide, they don't file). */
  canReport: boolean;
  /** Change fault status / risk (assistant of the lab). */
  canHandleFaults: boolean;
  /** Fulfil / deny lab requests (an assistant only until the request is forwarded). */
  canHandleRequests: boolean;
  /** Change a machine's working status. */
  canSetMachineStatus: boolean;
  /** See telemetry history, uptime and analytics for a machine. */
  canSeeTelemetryHistory: boolean;
}

export function abilitiesFor(user: User | null): Abilities {
  const role = (user?.role ?? 'No Roles') as Role;
  const isAdmin = role === 'Administrator';
  const isAssistant = role === 'Lab Assistant';
  const isIncharge = role === 'Lab Incharge';
  return {
    role,
    isAdmin,
    isAssistant,
    isIncharge,
    hasAccess: isAdmin || isAssistant || isIncharge,
    canReport: isAssistant || isIncharge,
    canHandleFaults: isAssistant,
    canHandleRequests: isAdmin || isAssistant,
    canSetMachineStatus: isAdmin || isAssistant,
    canSeeTelemetryHistory: isAdmin || isAssistant,
  };
}

export function useAbilities(): Abilities {
  const user = useAuthStore((s) => s.user);
  return abilitiesFor(user);
}
