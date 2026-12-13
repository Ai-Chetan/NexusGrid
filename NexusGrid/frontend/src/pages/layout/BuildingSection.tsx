/**
 * A building drawn as a cross-section: floors stacked top to bottom, each lab
 * a room on its floor, sized by how many machines it holds and coloured by
 * its health. Clicking a room opens it; clicking a floor label opens the floor.
 */
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ChevronRight, Monitor } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE } from '@/components/common/viz';
import type { LayoutChild } from '@/types';
import { plural } from './Tiles';

export default function BuildingSection({ floors, buildingName }: { floors: LayoutChild[]; buildingName: string }) {
  const navigate = useNavigate();
  // Top floor first, like looking at the building.
  const stacked = [...floors].sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
  return (
    <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 sm:p-8 overflow-x-auto">
      <div className="mx-auto max-w-5xl min-w-[560px]">
        {/* Roof */}
        <div className="mx-6 h-3 rounded-t-md bg-slate-300 dark:bg-slate-700" />
        <div className="mx-2 h-4 bg-slate-400 dark:bg-slate-600 rounded-t-sm flex items-center justify-center">
          <span className="text-[10px] font-medium tracking-wide text-white">{buildingName}</span>
        </div>
        <div className="border-x-4 border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
          {stacked.map((f, i) => {
            const st = f.stats;
            const rooms = st?.rooms ?? [];
            return (
              <div key={f.id} className={cn('flex items-stretch gap-3 p-3', i > 0 && 'border-t-2 border-slate-200 dark:border-slate-800')}>
                <button type="button" onClick={() => navigate(`/app/layout/${f.id}`)}
                  className="w-36 shrink-0 text-left rounded-xl px-3 py-2.5 bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors group">
                  <span className="flex items-center justify-between text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span className="truncate">{f.name}</span><ChevronRight className="w-4 h-4 opacity-0 group-hover:opacity-100" />
                  </span>
                  <span className="block text-[11px] text-slate-500 mt-0.5">{plural(rooms.length, 'lab')} · {plural(st?.devices ?? 0, 'machine')}</span>
                  {(st?.faults ?? 0) > 0 && <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400"><AlertTriangle className="w-3 h-3" />{st!.faults} open faults</span>}
                </button>
                <div className="flex-1 flex gap-2 min-h-[84px]">
                  {rooms.length === 0 ? (
                    <div className="flex-1 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-xs text-slate-400">No labs on this floor</div>
                  ) : rooms.map((r) => {
                    const h = HEALTH_STYLE[r.health];
                    return (
                      <button key={r.id} type="button" onClick={() => navigate(`/app/layout/${r.id}`)}
                        style={{ flexGrow: Math.max(r.devices, 4), borderTopColor: h.fill }}
                        title={`${r.name} · ${r.devices} machines · ${h.label}`}
                        className="basis-0 min-w-[96px] rounded-md border border-slate-200 dark:border-slate-700 border-t-[3px] bg-white dark:bg-slate-900 px-3 py-2 text-left transition-shadow hover:shadow-md">
                        <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{r.name}</span>
                        <span className="flex items-center gap-1 text-[11px] text-slate-500 mt-1"><Monitor className="w-3 h-3" />{r.devices}</span>
                        {/* Desks: a row of tiny screens, one per machine (up to 24). */}
                        <span className="mt-2 flex flex-wrap gap-[3px]">
                          {Array.from({ length: Math.min(r.devices, 24) }).map((_, k) => (
                            <span key={k} className="w-2 h-1.5 rounded-[1px] bg-slate-300 dark:bg-slate-600" />
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {stacked.length === 0 && <p className="p-8 text-center text-sm text-slate-500">No floors yet.</p>}
        </div>
        {/* Ground floor entrance + lawn */}
        <div className="mx-2 h-2 bg-slate-400 dark:bg-slate-600" />
        <div className="h-1.5 rounded-b bg-slate-300 dark:bg-slate-700" />
      </div>
    </div>
  );
}
