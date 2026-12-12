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
    <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-gradient-to-b from-sky-100 via-sky-50 to-emerald-50 dark:from-slate-900 dark:via-slate-950 dark:to-emerald-950/30 p-4 sm:p-8 overflow-x-auto">
      <div className="mx-auto max-w-5xl min-w-[560px]">
        {/* Roof */}
        <div className="mx-6 h-4 rounded-t-xl bg-violet-300/80 dark:bg-violet-900" />
        <div className="mx-2 h-3 bg-violet-400/80 dark:bg-violet-800 rounded-t-md flex items-center justify-center">
          <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-violet-900 dark:text-violet-200">{buildingName}</span>
        </div>
        <div className="border-x-[6px] border-violet-300 dark:border-violet-900 bg-white/70 dark:bg-slate-900/70 backdrop-blur">
          {stacked.map((f, i) => {
            const st = f.stats;
            const rooms = st?.rooms ?? [];
            return (
              <div key={f.id} className={cn('flex items-stretch gap-3 p-3', i > 0 && 'border-t-4 border-violet-200 dark:border-violet-950')}>
                <button type="button" onClick={() => navigate(`/app/layout/${f.id}`)}
                  className="w-36 shrink-0 text-left rounded-xl px-3 py-2.5 bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 transition-colors group">
                  <span className="flex items-center justify-between text-sm font-bold text-violet-900 dark:text-violet-200">
                    <span className="truncate">{f.name}</span><ChevronRight className="w-4 h-4 opacity-0 group-hover:opacity-100" />
                  </span>
                  <span className="block text-[11px] text-violet-700/80 dark:text-violet-300/70 mt-0.5">{plural(rooms.length, 'lab')} · {plural(st?.devices ?? 0, 'machine')}</span>
                  {(st?.faults ?? 0) > 0 && <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 dark:text-red-400"><AlertTriangle className="w-3 h-3" />{st!.faults} open faults</span>}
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
                        className={cn('basis-0 min-w-[96px] rounded-xl border-t-[6px] px-3 py-2 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-lg', h.soft, 'ring-1', h.ring)}>
                        <span className="block text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{r.name}</span>
                        <span className="flex items-center gap-1 text-[11px] text-slate-500 mt-1"><Monitor className="w-3 h-3" />{r.devices}</span>
                        {/* Desks: a row of tiny screens, one per machine (up to 24). */}
                        <span className="mt-2 flex flex-wrap gap-[3px]">
                          {Array.from({ length: Math.min(r.devices, 24) }).map((_, k) => (
                            <span key={k} className="w-2 h-1.5 rounded-[1px] opacity-70" style={{ background: h.fill }} />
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
        <div className="mx-2 h-3 bg-violet-400/80 dark:bg-violet-800" />
        <div className="h-3 rounded-b-lg bg-emerald-300/70 dark:bg-emerald-900/60" />
      </div>
    </div>
  );
}
