/**
 * What each item looks like on the plan. Containers summarise the health of
 * everything inside them; devices are drawn as the machine they are, tinted
 * by what needs doing. `compact` swaps the artwork for a light tile when a
 * level holds hundreds of items or the view is zoomed far out.
 */
import { memo } from 'react';
import { AlertTriangle, Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE, HealthBar } from '@/components/common/viz';
import type { LayoutChild } from '@/types';
import {
  BuildingVector, ComputerVector, FloorVector, PrinterVector, RackVector, RoomVector, RouterVector, ServerVector,
  SwitchVector, UPSVector,
} from './art';
import { STATE_HEX, STATE_STYLE, deviceState, iconFor, TYPE_LABEL } from './itemMeta';

const DEVICE_ART: Record<string, (p: { isDark: boolean; color: string }) => JSX.Element> = {
  computer: ComputerVector, server: ServerVector, network_switch: SwitchVector, router: RouterVector,
  printer: PrinterVector, ups: UPSVector, rack: RackVector,
};

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface TileVisualProps {
  child: LayoutChild;
  name: string;
  isDark: boolean;
  compact: boolean;
}

function WorkBadges({ faults, requests }: { faults: number; requests: number }) {
  if (!faults && !requests) return null;
  return (
    <span className="flex items-center gap-1.5">
      {faults > 0 && <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-red-600 dark:text-red-400" title="Open faults"><AlertTriangle className="w-3 h-3" />{faults}</span>}
      {requests > 0 && <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-slate-500" title="Pending requests"><Package className="w-3 h-3" />{requests}</span>}
    </span>
  );
}

function DeviceVisual({ child, name, isDark, compact }: TileVisualProps) {
  const state = deviceState(child);
  const style = STATE_STYLE[state];
  const Art = DEVICE_ART[child.item_type];
  if (compact || !Art) {
    const Icon = iconFor(child.item_type);
    return (
      <div className="h-full flex flex-col items-center justify-center gap-2 px-2">
        <span className="w-11 h-11 rounded-lg flex items-center justify-center text-white" style={{ background: STATE_HEX[state] }}>
          <Icon className="w-6 h-6" />
        </span>
        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 truncate max-w-full">{name}</span>
      </div>
    );
  }
  return (
    <div className="h-full flex flex-col">
      <div className="flex-1 min-h-0 px-3 pt-2.5">{Art({ isDark, color: STATE_HEX[state] })}</div>
      <div className="flex items-center gap-1.5 px-2.5 pb-2 pt-1">
        <span className={cn('w-2 h-2 rounded-full shrink-0', style.dot, state === 'online' && 'animate-pulse')} />
        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 truncate">{name}</span>
      </div>
    </div>
  );
}

function RoomVisual({ child, name, isDark }: TileVisualProps) {
  const st = child.stats;
  return (
    <div className="h-full flex flex-col">
      <div className="relative h-[104px] px-6 pt-3 bg-slate-50 dark:bg-slate-800/40 grayscale opacity-80">
        <RoomVector isDark={isDark} />

      </div>
      <div className="flex-1 px-3.5 pb-3 pt-1 flex flex-col justify-end gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{name}</span>
          <WorkBadges faults={st?.faults ?? 0} requests={st?.requests ?? 0} />
        </div>
        {st && st.devices > 0 ? <HealthBar stats={st} /> : <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800" />}
        <span className="text-[11px] text-slate-500">{plural(st?.devices ?? 0, 'machine')}{st && st.online ? ` · ${st.online} online` : ''}</span>
      </div>
    </div>
  );
}

function FloorVisual({ child, name, isDark }: TileVisualProps) {
  const st = child.stats;
  const rooms = st?.rooms ?? [];
  return (
    <div className="h-full flex flex-col p-3.5 gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{name}</span>
        <WorkBadges faults={st?.faults ?? 0} requests={st?.requests ?? 0} />
      </div>
      {rooms.length ? (
        // A mini floor plan: one block per room, coloured by its health.
        <div className="flex-1 min-h-0 grid gap-1.5 p-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40"
          style={{ gridTemplateColumns: `repeat(${Math.min(rooms.length, 4)}, minmax(0, 1fr))` }}>
          {rooms.slice(0, 8).map((r) => (
            <span key={r.id} className={cn('rounded px-1.5 py-1 text-[10px] font-medium truncate border-l-2 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300')}
              style={{ borderLeftColor: HEALTH_STYLE[r.health].fill }} title={`${r.name} · ${HEALTH_STYLE[r.health].label}`}>
              {r.name}
            </span>
          ))}
        </div>
      ) : (
        <div className="flex-1 min-h-0 opacity-60 grayscale"><FloorVector isDark={isDark} /></div>
      )}
      <span className="text-[11px] text-slate-500">{plural(child.child_count ?? 0, 'room')} · {plural(st?.devices ?? 0, 'machine')}</span>
    </div>
  );
}

function BuildingVisual({ child, name, isDark }: TileVisualProps) {
  const st = child.stats;
  const health = st?.health ?? 'empty';
  return (
    <div className="h-full flex flex-col">
      <div className="h-[150px] px-6 pt-3 bg-slate-50 dark:bg-slate-800/40 grayscale opacity-80">
        <BuildingVector isDark={isDark} />
      </div>
      <div className="flex-1 px-3.5 pb-3 flex flex-col justify-end gap-1.5">
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{name}</span>
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400"><span className={cn('w-1.5 h-1.5 rounded-full', HEALTH_STYLE[health].dot)} />{HEALTH_STYLE[health].label}</span>
          <WorkBadges faults={st?.faults ?? 0} requests={st?.requests ?? 0} />
        </div>
        <div className="flex flex-wrap gap-1">
          {(st?.rooms ?? []).slice(0, 14).map((r) => (
            <span key={r.id} className="w-2.5 h-2.5 rounded-sm" style={{ background: HEALTH_STYLE[r.health].fill }} title={r.name} />
          ))}
        </div>
        <span className="text-[11px] text-slate-500">{plural(child.child_count ?? 0, 'floor')} · {plural(st?.rooms.length ?? 0, 'lab')} · {plural(st?.devices ?? 0, 'machine')}</span>
      </div>
    </div>
  );
}

export const TileVisual = memo(function TileVisual(props: TileVisualProps) {
  switch (props.child.item_type) {
    case 'building': return <BuildingVisual {...props} />;
    case 'floor': return <FloorVisual {...props} />;
    case 'room': return <RoomVisual {...props} />;
    default: return <DeviceVisual {...props} />;
  }
});

export const tileLabel = (c: LayoutChild, name: string) => {
  if (c.stats) return `${name} · ${HEALTH_STYLE[c.stats.health].label}`;
  return `${name} · ${TYPE_LABEL[c.item_type] ?? c.item_type} · ${STATE_STYLE[deviceState(c)].label}`;
};
