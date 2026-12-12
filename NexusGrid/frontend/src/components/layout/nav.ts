import {
  Activity, AlertTriangle, BarChart3, Home, ListChecks, Map, Package, Settings, Users,
} from 'lucide-react';
import type { Role } from '@/types';

export interface NavItem {
  to: string;
  label: string;
  icon: React.ElementType;
  /** Exact match (only for the home route). */
  end?: boolean;
}

/** Navigation per role. Labels say what the page is *for* that role. */
export const NAV: Record<Role, NavItem[]> = {
  Administrator: [
    { to: '/app', label: 'Needs attention', icon: Home, end: true },
    { to: '/app/layout', label: 'Layout', icon: Map },
    { to: '/app/faults', label: 'Faults', icon: AlertTriangle },
    { to: '/app/requests', label: 'Requests', icon: Package },
    { to: '/app/machines', label: 'Machines', icon: Activity },
    { to: '/app/reports', label: 'Reports', icon: BarChart3 },
    { to: '/app/people', label: 'People & access', icon: Users },
    { to: '/app/settings', label: 'Settings', icon: Settings },
  ],
  'Lab Assistant': [
    { to: '/app', label: 'Work queue', icon: ListChecks, end: true },
    { to: '/app/layout', label: 'My labs', icon: Map },
    { to: '/app/faults', label: 'Faults', icon: AlertTriangle },
    { to: '/app/requests', label: 'Requests', icon: Package },
    { to: '/app/machines', label: 'Machines', icon: Activity },
    { to: '/app/reports', label: 'My reports', icon: BarChart3 },
  ],
  'Lab Incharge': [
    { to: '/app', label: 'My labs', icon: Home, end: true },
    { to: '/app/layout', label: 'Layout', icon: Map },
    { to: '/app/faults', label: 'My faults', icon: AlertTriangle },
    { to: '/app/requests', label: 'My requests', icon: Package },
  ],
  'No Roles': [],
};

export const PAGE_TITLES: [RegExp, string][] = [
  [/^\/app\/?$/, 'Home'],
  [/^\/app\/layout/, 'Layout'],
  [/^\/app\/system\//, 'Machine'],
  [/^\/app\/faults/, 'Faults'],
  [/^\/app\/requests/, 'Requests'],
  [/^\/app\/machines/, 'Machines'],
  [/^\/app\/reports/, 'Reports'],
  [/^\/app\/people/, 'People & access'],
  [/^\/app\/settings/, 'Settings'],
  [/^\/app\/profile/, 'Profile'],
];
