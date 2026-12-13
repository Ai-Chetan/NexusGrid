/**
 * The estate as a skyline: each building drawn in elevation, as tall as its
 * floor count, with one window per lab. Windows are plain unless the lab
 * needs attention (red) or a look (amber).
 */
import { useNavigate } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { HEALTH_STYLE } from '@/components/common/viz';
import type { Health, LayoutChild } from '@/types';
import { plural } from './Tiles';

const WINDOW: Record<Health, string> = {
  bad: 'bg-red-500',
  warn: 'bg-amber-400',
  good: 'bg-slate-200 dark:bg-slate-600',
  empty: 'bg-slate-100 dark:bg-slate-800 border border-dashed border-slate-300 dark:border-slate-600',
};

function Building({ b }: { b: LayoutChild }) {
  const navigate = useNavigate();
  const st = b.stats;
  const floors = Math.max(b.child_count ?? 1, 1);
  const rooms = st?.rooms ?? [];
  const cols = Math.max(4, Math.ceil(rooms.length / floors));
  const health = HEALTH_STYLE[st?.health ?? 'empty'];
  return (
    <button type="button" onClick={() => navigate(`/app/layout/${b.id}`)}
      className="group flex flex-col items-center gap-3 focus:outline-none" title={`${b.name} · ${health.label}`}>
      <span className="flex flex-col items-center">
        <span className="w-2/3 h-2 rounded-t bg-slate-300 dark:bg-slate-700" />
        <span className="border-[3px] border-b-0 border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 pt-3 group-hover:border-brand-400 transition-colors"
          style={{ width: Math.max(200, cols * 40 + 32) }}>
          {Array.from({ length: floors }).map((_, f) => (
            <span key={f} className="flex gap-2.5 justify-center mb-3">
              {Array.from({ length: cols }).map((__, c) => {
                const room = rooms[f * cols + c];
                return <span key={c} className={cn('w-7 h-9 rounded-[2px]', room ? WINDOW[room.health] : 'bg-slate-50 dark:bg-slate-800/60')} title={room ? `${room.name} · ${HEALTH_STYLE[room.health].label}` : undefined} />;
              })}
            </span>
          ))}
          <span className="flex justify-center"><span className="w-12 h-10 rounded-t-sm border-2 border-b-0 border-slate-300 dark:border-slate-600" /></span>
        </span>
      </span>
      <span className="text-center">
        <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-brand-600">{b.name}</span>
        <span className="block text-[11px] text-slate-500">{plural(floors, 'floor')} · {plural(rooms.length, 'lab')} · {plural(st?.devices ?? 0, 'machine')}</span>
        {(st?.faults ?? 0) > 0 && <span className="inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400"><AlertTriangle className="w-3 h-3" />{st!.faults} open faults</span>}
      </span>
    </button>
  );
}

export default function Skyline({ buildings }: { buildings: LayoutChild[] }) {
  const sorted = [...buildings].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return (
    <div className="card p-6 overflow-x-auto">
      <div className="min-w-max flex items-end justify-center gap-16 px-6 pt-4">
        {sorted.map((b) => <Building key={b.id} b={b} />)}
      </div>
      {/* ground: buildings stand on it (labels sit below) */}
      <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 mt-6 pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
        <span>One window per lab:</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-3 rounded-[2px] bg-slate-200 dark:bg-slate-600" />Healthy</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-3 rounded-[2px] bg-amber-400" />Needs a look</span>
        <span className="flex items-center gap-1.5"><span className="w-2.5 h-3 rounded-[2px] bg-red-500" />Needs attention</span>
      </div>
    </div>
  );
}
