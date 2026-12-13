/**
 * One small mark per machine, laid out in desk rows. Neutral unless the
 * machine needs attention: red = non-functional, amber = stopped reporting.
 */
import { cn } from '@/lib/utils';

interface Props { devices: number; online: number; offline: number; broken: number; cols: number; max: number; size?: 'sm' | 'md' }

export default function DeskMarks({ devices, online, offline, broken, cols, max, size = 'md' }: Props) {
  if (devices === 0) return null;
  const shown = Math.min(devices, max);
  const w = size === 'sm' ? 8 : 12;
  return (
    <span className="inline-grid gap-x-1 gap-y-1.5" style={{ gridTemplateColumns: `repeat(${cols}, ${w}px)` }}>
      {Array.from({ length: shown }).map((_, i) => (
        <span key={i} className={cn('rounded-[2px]', size === 'sm' ? 'h-1.5' : 'h-2',
          i < broken ? 'bg-red-500'
            : i < broken + offline ? 'bg-amber-500'
              : i < broken + offline + online ? 'bg-slate-500 dark:bg-slate-400'
                : 'bg-slate-200 dark:bg-slate-700')} />
      ))}
      {devices > max && <span className="col-span-full text-[10px] leading-none text-slate-400">+{devices - max} more</span>}
    </span>
  );
}

export function DeskLegend() {
  return (
    <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
      <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-[2px] bg-slate-500" />Online</span>
      <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-[2px] bg-slate-200 dark:bg-slate-700" />No agent / off</span>
      <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-[2px] bg-amber-500" />Stopped reporting</span>
      <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-[2px] bg-red-500" />Non-functional</span>
    </div>
  );
}

/** Top edge of a room card: coloured only when the room needs something. */
export const HEALTH_EDGE: Record<string, string> = {
  bad: 'border-t-red-500',
  warn: 'border-t-amber-400',
  good: 'border-t-slate-300 dark:border-t-slate-600',
  empty: 'border-t-slate-200 dark:border-t-slate-700',
};
