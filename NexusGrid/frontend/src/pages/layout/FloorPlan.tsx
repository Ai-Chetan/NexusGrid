/**
 * A floor drawn as a plan: equal-sized rooms on both sides of a corridor,
 * each filled with one desk mark per machine. Rooms keep the order they were
 * given in Arrange (row by row): the first half line the top of the corridor,
 * the rest the bottom. Rows wrap, so a long floor never runs off the page.
 */
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE } from '@/components/common/viz';
import type { LayoutChild } from '@/types';
import { plural } from './Tiles';
import { byPlacement } from './itemMeta';
import DeskMarks, { DeskLegend, HEALTH_EDGE } from './DeskMarks';

function Room({ room, door }: { room: LayoutChild; door: 'top' | 'bottom' | null }) {
  const navigate = useNavigate();
  const st = room.stats;
  const devices = st?.devices ?? 0;
  const health = st?.health ?? 'empty';
  const hs = HEALTH_STYLE[health];
  return (
    <button
      type="button"
      onClick={() => navigate(`/app/layout/${room.id}`)}
      className={cn('group relative w-[232px] h-[188px] shrink-0 text-left flex flex-col gap-1.5 p-3 bg-white dark:bg-slate-900',
        'border-2 border-slate-300 dark:border-slate-600 border-t-4 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500', HEALTH_EDGE[health])}
      title={`${room.name} · ${hs.label}`}
    >
      {door && <span aria-hidden className={cn('absolute left-6 w-10 h-1 bg-slate-100 dark:bg-slate-950', door === 'top' ? '-bottom-[3px]' : '-top-1')} />}
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100 truncate group-hover:text-brand-600">{room.name}</span>
          <span className="flex items-center gap-1.5 text-[11px] text-slate-500"><span className={cn('w-1.5 h-1.5 rounded-full', hs.dot)} />{hs.label}</span>
        </span>
        <span className="flex items-center gap-2 text-[11px] shrink-0">
          {(st?.faults ?? 0) > 0 && <span className="inline-flex items-center gap-0.5 text-red-600 dark:text-red-400" title="Open faults"><AlertTriangle className="w-3 h-3" />{st!.faults}</span>}
          {(st?.requests ?? 0) > 0 && <span className="inline-flex items-center gap-0.5 text-slate-500" title="Pending requests"><Package className="w-3 h-3" />{st!.requests}</span>}
        </span>
      </span>
      <span className="flex-1 pt-1 overflow-hidden">
        <DeskMarks devices={devices} online={st?.online ?? 0} offline={st?.offline ?? 0} broken={st?.broken ?? 0} cols={12} max={60} />
      </span>
      {devices > 0 && <span className="text-[11px] text-slate-500">{plural(devices, 'machine')}{st?.online ? ` · ${st.online} online` : ''}</span>}
    </button>
  );
}

export default function FloorPlan({ rooms, corridor = true }: { rooms: LayoutChild[]; corridor?: boolean }) {
  const ordered = [...rooms].sort(byPlacement);
  const half = Math.ceil(ordered.length / 2);
  const top = ordered.slice(0, half);
  const bottom = ordered.slice(half);
  return (
    <div className="card p-4 sm:p-6 overflow-x-auto">
      {!corridor ? (
        <div className="flex flex-wrap justify-center gap-4">{ordered.map((r) => <Room key={r.id} room={r} door={null} />)}</div>
      ) : (
        <div className="w-fit max-w-full mx-auto border-[6px] border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-950">
          <div className="flex flex-wrap">{top.map((r) => <Room key={r.id} room={r} door="top" />)}</div>
          <div className="h-12 flex items-center justify-between px-4 border-y-2 border-dashed border-slate-200 dark:border-slate-800">
            <span className="text-[11px] tracking-wide text-slate-400">Corridor</span>
            <span aria-hidden className="flex flex-col gap-[3px] w-10" title="Stairs">
              {Array.from({ length: 5 }).map((_, i) => <span key={i} className="h-[3px] rounded bg-slate-300 dark:bg-slate-700" />)}
            </span>
          </div>
          {bottom.length > 0 && <div className="flex flex-wrap">{bottom.map((r) => <Room key={r.id} room={r} door="bottom" />)}</div>}
        </div>
      )}
      <div className="mt-4"><DeskLegend /></div>
    </div>
  );
}
