import {
  Building2, DoorOpen, HardDrive, Layers, Monitor, Network, Package, Printer, Server, Wifi, Zap,
} from 'lucide-react';
import type { LayoutChild } from '@/types';

export const TYPE_ICON: Record<string, React.ElementType> = {
  building: Building2, floor: Layers, room: DoorOpen,
  computer: Monitor, server: Server, network_switch: Network,
  router: Wifi, printer: Printer, ups: Zap, rack: HardDrive,
};
export const iconFor = (t: string) => TYPE_ICON[t] ?? Package;

export const TYPE_LABEL: Record<string, string> = {
  building: 'Building', floor: 'Floor', room: 'Room / lab',
  computer: 'Computer', server: 'Server', network_switch: 'Switch',
  router: 'Router', printer: 'Printer', ups: 'UPS', rack: 'Rack',
};

export const CONTAINER_TYPES = new Set(['building', 'floor', 'room']);
export const DEVICE_TYPES = ['computer', 'server', 'network_switch', 'router', 'printer', 'ups', 'rack'];

/** What can be created inside each level (mirrors ALLOWED_CHILDREN on the server). */
export const CHILD_TYPE: Record<string, string[]> = {
  root: ['building'],
  building: ['floor'],
  floor: ['room'],
  room: DEVICE_TYPES,
};

export type DeviceState = 'fault' | 'request' | 'broken' | 'online' | 'on' | 'off' | 'unknown';

/** One colour per device, by what someone should do about it first. */
export function deviceState(c: LayoutChild): DeviceState {
  if (c.alert === 'fault') return 'fault';
  if (c.alert === 'request') return 'request';
  if (c.status === 'non-functional') return 'broken';
  if (c.online) return 'online';
  if (c.status === 'active') return 'on';
  if (c.status === 'inactive') return 'off';
  return 'unknown';
}

// Colour only where action is needed: red = fault / broken, amber = waiting
// on a request. Healthy machines stay neutral; a small dot shows online.
export const STATE_STYLE: Record<DeviceState, { label: string; dot: string; ring: string }> = {
  fault:   { label: 'Open fault',          dot: 'bg-red-500',     ring: 'border-red-300 dark:border-red-800' },
  request: { label: 'Pending request',     dot: 'bg-amber-500',   ring: 'border-amber-300 dark:border-amber-800' },
  broken:  { label: 'Non-functional',      dot: 'bg-red-700',     ring: 'border-red-400 dark:border-red-700' },
  online:  { label: 'Online',              dot: 'bg-emerald-500', ring: 'border-slate-200 dark:border-slate-700' },
  on:      { label: 'Marked active',       dot: 'bg-slate-400',   ring: 'border-slate-200 dark:border-slate-700' },
  off:     { label: 'Off / not reporting', dot: 'bg-slate-300',   ring: 'border-slate-200 dark:border-slate-700' },
  unknown: { label: 'Unknown',             dot: 'bg-slate-200',   ring: 'border-slate-200 dark:border-slate-700' },
};

// Plan geometry: tiles snap to a 24px grid (same grid the old canvas saved positions on).
export const SNAP = 24;
export const snap = (v: number) => Math.round(v / SNAP) * SNAP;
export const TILE: Record<string, { w: number; h: number; stepX: number; stepY: number }> = {
  device: { w: 112, h: 104, stepX: 136, stepY: 136 },
  room: { w: 240, h: 196, stepX: 264, stepY: 216 },
  floor: { w: 312, h: 168, stepX: 336, stepY: 192 },
  building: { w: 216, h: 268, stepX: 240, stepY: 288 },
};
export const tileSize = (t: string) => TILE[t] ?? TILE.device;

/** Hex colour per device state, for tinting the illustrations. */
export const STATE_HEX: Record<DeviceState, string> = {
  fault: '#dc2626', request: '#d97706', broken: '#991b1b', online: '#475569', on: '#64748b', off: '#cbd5e1', unknown: '#e2e8f0',
};

/**
 * Order things the way they were placed in Arrange: row by row (top to
 * bottom), left to right within a row. Items within ROW_BAND px vertically
 * count as one row, so a slightly lower tile does not jump a row.
 */
const ROW_BAND = 72;
export function byPlacement<T extends { x: number; y: number; name: string }>(a: T, b: T): number {
  const ra = Math.round(a.y / ROW_BAND);
  const rb = Math.round(b.y / ROW_BAND);
  return ra - rb || a.x - b.x || a.name.localeCompare(b.name, undefined, { numeric: true });
}

const ORDINALS = ['ground', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth'];

/** Storey number from a floor's name ("Ground", "First Floor", "Floor 3", "2nd", "Basement", "B2"); null if unknown. */
export function floorLevel(name: string): number | null {
  const n = name.trim().toLowerCase();
  const basement = n.match(/^(?:b|basement|lower ground)\s*-?\s*(\d+)?\b/);
  if (basement) return -(Number(basement[1] ?? 1) || 1);
  if (/\b(ground|g)\b/.test(n) || /^gf\b/.test(n)) return 0;
  const word = ORDINALS.findIndex((w) => new RegExp(`\\b${w}\\b`).test(n));
  if (word >= 0) return word;
  const digits = n.match(/-?\d+/);
  return digits ? Number(digits[0]) : null;
}

/** Bottom floor first; floors whose name gives no storey keep name order after the known ones. */
export function byFloorLevel(a: { name: string }, b: { name: string }): number {
  const la = floorLevel(a.name), lb = floorLevel(b.name);
  if (la != null && lb != null && la !== lb) return la - lb;
  if (la != null && lb == null) return -1;
  if (la == null && lb != null) return 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true });
}
