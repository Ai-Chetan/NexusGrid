/**
 * The estate as a skyline: buildings in the order they were placed in
 * Arrange, each drawn in elevation with one storey per floor and one window
 * per lab on that floor. Windows are plain unless the lab needs a look
 * (amber) or attention (red).
 */
import { useNavigate } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE } from '@/components/common/viz';
import type { Health, LayoutChild, RoomSummary } from '@/types';
import { plural } from './Tiles';
import { byPlacement } from './itemMeta';

const WINDOW: Record<Health, string> = {
  bad: 'bg-red-500',
  warn: 'bg-amber-400',
  good: 'bg-slate-200 dark:bg-slate-600',
  empty: 'bg-white dark:bg-slate-800 border border-dashed border-slate-300 dark:border-slate-600',
};
const MAX_WINDOWS = 8;

/** Storeys top floor first; floors with no labs still get a (blank) storey. */
function storeys(b: LayoutChild): { key: string; name: string; rooms: RoomSummary[] }[] {
  const byFloor = new Map<string, { key: string; name: string; rooms: RoomSummary[] }>();
  for (const r of [...(b.stats?.rooms ?? [])].sort(byPlacement)) {
    const key = String(r.floor_id ?? 'none');
    if (!byFloor.has(key)) byFloor.set(key, { key, name: r.floor_name ?? '', rooms: [] });
    byFloor.get(key)!.rooms.push(r);
  }
  const list = [...byFloor.values()].sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
  const blanks = Math.max(0, (b.child_count ?? 0) - list.length);
  return [...Array.from({ length: blanks }, (_, i) => ({ key: `blank-${i}`, name: '', rooms: [] })), ...list];
}

function Building({ b }: { b: LayoutChild }) {
  const navigate = useNavigate();
  const st = b.stats;
  const floors = storeys(b);
  const labs = st?.rooms.length ?? 0;
  const cols = Math.max(3, Math.min(MAX_WINDOWS, Math.max(0, ...floors.map((f) => f.rooms.length))));
  const health = HEALTH_STYLE[st?.health ?? 'empty'];
  return (
    <button type="button" onClick={() => navigate(`/app/layout/${b.id}`)}
      className="group flex flex-col items-center gap-3 focus:outline-none" title={`${b.name} · ${health.label}`}>
      <span className="flex flex-col items-center">
        <span className="w-2/3 h-2 rounded-t bg-slate-200 dark:bg-slate-800" />
        <span className="border-[3px] border-b-0 border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 px-4 pt-4 group-hover:border-slate-400 dark:group-hover:border-slate-500 transition-colors"
          style={{ width: cols * 36 + 40 }}>
          {floors.length === 0 && <span className="block h-10" />}
          {floors.map((f) => (
            <span key={f.key} className="flex gap-2 justify-center mb-3" title={f.name || undefined}>
              {Array.from({ length: cols }).map((_, c) => {
                const room = f.rooms[c];
                const extra = c === cols - 1 && f.rooms.length > cols ? f.rooms.length - cols + 1 : 0;
                return (
                  <span key={c} title={room ? `${room.name} · ${HEALTH_STYLE[room.health].label}` : undefined}
                    className={cn('w-7 h-9 rounded-[2px] flex items-center justify-center text-[9px] font-medium text-slate-600 dark:text-slate-200',
                      room ? WINDOW[extra ? 'good' : room.health] : 'bg-slate-100 dark:bg-slate-800/60')}>
                    {extra > 0 && `+${extra}`}
                  </span>
                );
              })}
            </span>
          ))}
          <span className="flex justify-center"><span className="w-12 h-10 rounded-t-sm border-2 border-b-0 border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800" /></span>
        </span>
      </span>
      <span className="text-center">
        <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-brand-600">{b.name}</span>
        <span className="block text-[11px] text-slate-500">{plural(b.child_count ?? 0, 'floor')} · {plural(labs, 'lab')} · {plural(st?.devices ?? 0, 'machine')}</span>
        {(st?.faults ?? 0) > 0 && <span className="inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400"><AlertTriangle className="w-3 h-3" />{plural(st!.faults, 'open fault')}</span>}
      </span>
    </button>
  );
}

export default function Skyline({ buildings }: { buildings: LayoutChild[] }) {
  const ordered = [...buildings].sort(byPlacement);
  return (
    <div className="card p-6 overflow-x-auto">
      <div className="min-w-max flex items-end justify-center gap-16 px-6 pt-4">
        {ordered.map((b) => <Building key={b.id} b={b} />)}
      </div>
      <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 mt-6 pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
        <span>One storey per floor, one window per lab:</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-3 rounded-[2px] bg-slate-200 dark:bg-slate-600" />Healthy</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-3 rounded-[2px] bg-amber-400" />Needs a look</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-3 rounded-[2px] bg-red-500" />Needs attention</span>
      </div>
    </div>
  );
}
