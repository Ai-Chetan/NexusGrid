/**
 * A floor drawn as a plan: rooms on both sides of a corridor, each sized by
 * how many machines it holds and filled with one desk mark per machine.
 * Marks are neutral unless the machine needs attention (red = broken,
 * amber = stopped reporting), so the troubled rooms stand out.
 */
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE } from '@/components/common/viz';
import type { LayoutChild } from '@/types';
import { plural } from './Tiles';

const MAX_MARKS = 96;
/** Desk rows a little wider than deep, like a real lab. */
const deskColumns = (n: number) => Math.max(4, Math.min(12, Math.ceil(Math.sqrt(Math.min(n, MAX_MARKS) * 1.6))));
const roomWidth = (n: number) => Math.max(210, deskColumns(n) * 20 + 40);

function DeskMarks({ devices, online, offline, broken }: { devices: number; online: number; offline: number; broken: number }) {
  const marks: string[] = [];
  for (let i = 0; i < Math.min(devices, MAX_MARKS); i++) {
    marks.push(i < broken ? 'bg-red-500' : i < broken + offline ? 'bg-amber-500' : i < broken + offline + online ? 'bg-slate-500 dark:bg-slate-400' : 'bg-slate-200 dark:bg-slate-700');
  }
  const cols = deskColumns(devices);
  return (
    <span className="inline-grid gap-x-1.5 gap-y-2" style={{ gridTemplateColumns: `repeat(${cols}, 14px)` }}>
      {marks.map((c, i) => <span key={i} className={cn('w-3.5 h-2.5 rounded-[2px]', c)} />)}
      {devices > MAX_MARKS && <span className="col-span-full text-[10px] text-slate-400">+{devices - MAX_MARKS} more</span>}
    </span>
  );
}

function Room({ room, side }: { room: LayoutChild; side: 'top' | 'bottom' | null }) {
  const navigate = useNavigate();
  const st = room.stats;
  const devices = st?.devices ?? room.child_count ?? 0;
  const health = HEALTH_STYLE[st?.health ?? 'empty'];
  return (
    <button
      type="button"
      onClick={() => navigate(`/app/layout/${room.id}`)}
      style={{ width: roomWidth(devices) }}
      className="group relative shrink-0 min-h-[176px] -ml-[3px] first:ml-0 text-left bg-white dark:bg-slate-900 border-[3px] border-slate-300 dark:border-slate-600 p-3 flex flex-col gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      title={`${room.name} · ${health.label}`}
    >
      {side && (
      <span aria-hidden className={cn('absolute left-6 w-10 h-[3px] bg-slate-100 dark:bg-slate-950', side === 'top' ? '-bottom-[3px]' : '-top-[3px]')} />)}
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100 truncate group-hover:text-brand-600">{room.name}</span>
          <span className="flex items-center gap-1.5 text-[11px] text-slate-500"><span className={cn('w-1.5 h-1.5 rounded-full', health.dot)} />{health.label}</span>
        </span>
        <span className="flex items-center gap-2 text-[11px] shrink-0">
          {(st?.faults ?? 0) > 0 && <span className="inline-flex items-center gap-0.5 text-red-600 dark:text-red-400" title="Open faults"><AlertTriangle className="w-3 h-3" />{st!.faults}</span>}
          {(st?.requests ?? 0) > 0 && <span className="inline-flex items-center gap-0.5 text-slate-500" title="Pending requests"><Package className="w-3 h-3" />{st!.requests}</span>}
        </span>
      </span>
      <span className="flex-1 py-1">
        {st && devices > 0
          ? <DeskMarks devices={devices} online={st.online} offline={st.offline} broken={st.broken} />
          : <span className="text-xs text-slate-400">No machines yet</span>}
      </span>
      <span className="text-[11px] text-slate-500">{plural(devices, 'machine')}{st?.online ? ` · ${st.online} online` : ''}</span>
    </button>
  );
}

export default function FloorPlan({ rooms, corridor = true }: { rooms: LayoutChild[]; corridor?: boolean }) {
  const sorted = [...rooms].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const top = sorted.filter((_, i) => i % 2 === 0);
  const bottom = sorted.filter((_, i) => i % 2 === 1);
  return (
    <div className="card p-4 sm:p-6 overflow-x-auto">
      {!corridor ? (
        <div className="flex flex-wrap justify-center gap-4">{sorted.map((r) => <Room key={r.id} room={r} side={null} />)}</div>
      ) : (
      <div className="w-fit mx-auto rounded-sm border-[6px] border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-950">
        <div className="flex items-stretch">{top.map((r) => <Room key={r.id} room={r} side="top" />)}</div>
        <div className="relative h-14 flex items-center justify-between px-4">
          <span className="text-[11px] tracking-wide text-slate-400">Corridor</span>
          {/* stairwell */}
          <span aria-hidden className="flex flex-col gap-[3px] w-10">
            {Array.from({ length: 5 }).map((_, i) => <span key={i} className="h-[3px] rounded bg-slate-300 dark:bg-slate-700" />)}
          </span>
        </div>
        {bottom.length > 0 && <div className="flex items-stretch">{bottom.map((r) => <Room key={r.id} room={r} side="bottom" />)}</div>}
      </div>
      )}
      <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 mt-4 text-[11px] text-slate-500">
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-2 rounded-[2px] bg-slate-500" />Online</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-2 rounded-[2px] bg-slate-200 dark:bg-slate-700" />No agent / off</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-2 rounded-[2px] bg-amber-500" />Stopped reporting</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-2 rounded-[2px] bg-red-500" />Non-functional</span>
      </div>
    </div>
  );
}
