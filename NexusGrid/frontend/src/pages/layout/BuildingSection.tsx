/**
 * A building drawn as a cross-section: floors stacked top to bottom, each lab
 * a room on its floor. Every room is the same size and rooms wrap inside
 * their floor, so a busy floor grows taller instead of spilling out of the
 * building. Rooms keep the order they were given in Arrange.
 */
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ChevronRight, Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE } from '@/components/common/viz';
import type { LayoutChild, RoomSummary } from '@/types';
import { plural } from './Tiles';
import { byPlacement } from './itemMeta';
import DeskMarks, { DeskLegend, HEALTH_EDGE } from './DeskMarks';

function RoomCard({ r }: { r: RoomSummary }) {
  const navigate = useNavigate();
  const h = HEALTH_STYLE[r.health];
  return (
    <button type="button" onClick={() => navigate(`/app/layout/${r.id}`)}
      title={`${r.name} · ${plural(r.devices, 'machine')} · ${h.label}`}
      className={cn('w-[164px] h-[112px] shrink-0 flex flex-col rounded-md border border-slate-200 dark:border-slate-700 border-t-[3px] bg-white dark:bg-slate-900 px-3 py-2 text-left',
        'hover:border-slate-300 dark:hover:border-slate-600 hover:shadow-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500', HEALTH_EDGE[r.health])}>
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{r.name}</span>
        <span className="flex items-center gap-1.5 text-[10px] shrink-0">
          {r.faults > 0 && <span className="inline-flex items-center gap-0.5 text-red-600 dark:text-red-400"><AlertTriangle className="w-3 h-3" />{r.faults}</span>}
          {r.requests > 0 && <span className="inline-flex items-center gap-0.5 text-slate-500"><Package className="w-3 h-3" />{r.requests}</span>}
        </span>
      </span>
      <span className="text-[11px] text-slate-500">{r.devices ? plural(r.devices, 'machine') : 'No machines yet'}</span>
      <span className="mt-auto">
        <DeskMarks devices={r.devices} online={r.online} offline={r.offline} broken={r.broken} cols={10} max={30} size="sm" />
      </span>
    </button>
  );
}

export default function BuildingSection({ floors, buildingName }: { floors: LayoutChild[]; buildingName: string }) {
  const navigate = useNavigate();
  // Top floor first, like looking at the building from outside.
  const stacked = [...floors].sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
  return (
    <div className="card p-4 sm:p-8 overflow-x-auto">
      <div className="mx-auto max-w-6xl min-w-[560px]">
        {/* Roof */}
        <div className="mx-8 h-2.5 rounded-t-md bg-slate-200 dark:bg-slate-800" />
        <div className="mx-3 h-5 rounded-t-sm bg-slate-300 dark:bg-slate-700 flex items-center justify-center">
          <span className="text-[10px] font-medium tracking-wide text-slate-700 dark:text-slate-200 truncate px-2">{buildingName}</span>
        </div>
        <div className="border-x-[6px] border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950">
          {stacked.map((f, i) => {
            const st = f.stats;
            const rooms = [...(st?.rooms ?? [])].sort(byPlacement);
            return (
              <div key={f.id} className={cn('flex items-start gap-4 p-3', i > 0 && 'border-t-[3px] border-slate-300 dark:border-slate-700')}>
                <button type="button" onClick={() => navigate(`/app/layout/${f.id}`)}
                  className="group w-36 shrink-0 self-stretch flex flex-col justify-start text-left rounded-md px-3 py-2.5 hover:bg-white dark:hover:bg-slate-900 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  <span className="flex items-center justify-between gap-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span className="truncate">{f.name}</span><ChevronRight className="w-4 h-4 shrink-0 text-slate-400 opacity-0 group-hover:opacity-100" />
                  </span>
                  <span className="block text-[11px] text-slate-500 mt-0.5">{plural(rooms.length, 'lab')} · {plural(st?.devices ?? 0, 'machine')}</span>
                  {(st?.faults ?? 0) > 0 && <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400"><AlertTriangle className="w-3 h-3" />{plural(st!.faults, 'open fault')}</span>}
                </button>
                <div className="flex-1 min-w-0 flex flex-wrap gap-2">
                  {rooms.length === 0
                    ? <div className="w-full h-[112px] rounded-md border-2 border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-xs text-slate-400">No labs on this floor</div>
                    : rooms.map((r) => <RoomCard key={r.id} r={r} />)}
                </div>
              </div>
            );
          })}
          {stacked.length === 0 && <p className="p-8 text-center text-sm text-slate-500">No floors yet.</p>}
        </div>
        {/* Ground */}
        <div className="h-1.5 bg-slate-300 dark:bg-slate-700" />
        <div className="mt-4"><DeskLegend /></div>
      </div>
    </div>
  );
}
