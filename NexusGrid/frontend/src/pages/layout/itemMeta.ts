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

export const STATE_STYLE: Record<DeviceState, { label: string; dot: string; ring: string }> = {
  fault:   { label: 'Open fault',        dot: 'bg-red-500',     ring: 'border-red-400 dark:border-red-500' },
  request: { label: 'Pending request',   dot: 'bg-blue-500',    ring: 'border-blue-400 dark:border-blue-500' },
  broken:  { label: 'Non-functional',    dot: 'bg-red-700',     ring: 'border-red-600 dark:border-red-700' },
  online:  { label: 'Online',            dot: 'bg-emerald-500', ring: 'border-emerald-400 dark:border-emerald-600' },
  on:      { label: 'Marked active',     dot: 'bg-emerald-300', ring: 'border-emerald-200 dark:border-emerald-800' },
  off:     { label: 'Off / not reporting', dot: 'bg-slate-400', ring: 'border-slate-200 dark:border-slate-700' },
  unknown: { label: 'Unknown',           dot: 'bg-slate-300',   ring: 'border-slate-200 dark:border-slate-700' },
};

// Plan geometry: tiles snap to a 24px grid (same grid the old canvas saved positions on).
export const SNAP = 24;
export const snap = (v: number) => Math.round(v / SNAP) * SNAP;
export const TILE: Record<string, { w: number; h: number; stepX: number; stepY: number }> = {
  device: { w: 148, h: 132, stepX: 168, stepY: 168 },
  room: { w: 240, h: 196, stepX: 264, stepY: 216 },
  floor: { w: 312, h: 168, stepX: 336, stepY: 192 },
  building: { w: 216, h: 268, stepX: 240, stepY: 288 },
};
export const tileSize = (t: string) => TILE[t] ?? TILE.device;

/** Hex colour per device state, for tinting the illustrations. */
export const STATE_HEX: Record<DeviceState, string> = {
  fault: '#ef4444', request: '#3b82f6', broken: '#b91c1c', online: '#10b981', on: '#34d399', off: '#94a3b8', unknown: '#cbd5e1',
};
