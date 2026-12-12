/** Small, dependency-free visual pieces: meters, health bars, rings. */
import { cn } from '@/lib/utils';
import type { ContainerStats, Health } from '@/types';

export const HEALTH_STYLE: Record<Health, { label: string; dot: string; text: string; soft: string; ring: string; fill: string }> = {
  good:  { label: 'Healthy',        dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-300', soft: 'bg-emerald-50 dark:bg-emerald-950/40', ring: 'ring-emerald-200 dark:ring-emerald-800', fill: '#10b981' },
  warn:  { label: 'Needs a look',   dot: 'bg-amber-500',   text: 'text-amber-700 dark:text-amber-300',     soft: 'bg-amber-50 dark:bg-amber-950/40',     ring: 'ring-amber-200 dark:ring-amber-800',     fill: '#f59e0b' },
  bad:   { label: 'Needs attention', dot: 'bg-red-500',    text: 'text-red-700 dark:text-red-300',         soft: 'bg-red-50 dark:bg-red-950/40',         ring: 'ring-red-200 dark:ring-red-800',         fill: '#ef4444' },
  empty: { label: 'No machines',    dot: 'bg-slate-300',   text: 'text-slate-500',                         soft: 'bg-slate-50 dark:bg-slate-800/50',     ring: 'ring-slate-200 dark:ring-slate-700',     fill: '#94a3b8' },
};

export function HealthChip({ health, className }: { health: Health; className?: string }) {
  const h = HEALTH_STYLE[health];
  return (
    <span className={cn('inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1', h.soft, h.text, h.ring, className)}>
      <span className={cn('w-1.5 h-1.5 rounded-full', h.dot)} />{h.label}
    </span>
  );
}

/** Horizontal usage meter (CPU / RAM / disk), colour by threshold. */
export function Meter({ label, value, className }: { label?: string; value: number | null | undefined; className?: string }) {
  const v = value == null ? null : Math.max(0, Math.min(100, value));
  const color = v == null ? 'bg-slate-300' : v > 85 ? 'bg-red-500' : v > 60 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className={cn('min-w-0', className)} title={label ? `${label} ${v == null ? '—' : `${v.toFixed(0)}%`}` : undefined}>
      {label && (
        <div className="flex justify-between text-[10px] font-medium text-slate-500 mb-1">
          <span>{label}</span><span className="tabular-nums text-slate-700 dark:text-slate-300">{v == null ? '—' : `${v.toFixed(0)}%`}</span>
        </div>
      )}
      <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        {v != null && <div className={cn('h-full rounded-full', color)} style={{ width: `${Math.max(v, 3)}%` }} />}
      </div>
    </div>
  );
}

/** Stacked bar of machine states under a container. */
export function HealthBar({ stats, className, showLegend }: { stats: Pick<ContainerStats, 'devices' | 'online' | 'offline' | 'broken'>; className?: string; showLegend?: boolean }) {
  const total = stats.devices || 1;
  const quiet = Math.max(stats.devices - stats.online - stats.offline - stats.broken, 0);
  const parts = [
    { n: stats.online, c: 'bg-emerald-500', l: 'online' },
    { n: quiet, c: 'bg-slate-300 dark:bg-slate-600', l: 'no agent / off' },
    { n: stats.offline, c: 'bg-amber-500', l: 'stopped reporting' },
    { n: stats.broken, c: 'bg-red-500', l: 'non-functional' },
  ];
  return (
    <div className={className}>
      <div className="flex h-2 rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800">
        {stats.devices > 0 && parts.map((p) => p.n > 0 && <div key={p.l} className={p.c} style={{ width: `${(p.n / total) * 100}%` }} title={`${p.n} ${p.l}`} />)}
      </div>
      {showLegend && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[10px] text-slate-500">
          {parts.filter((p) => p.n).map((p) => <span key={p.l} className="flex items-center gap-1"><span className={cn('w-1.5 h-1.5 rounded-full', p.c)} />{p.n} {p.l}</span>)}
        </div>
      )}
    </div>
  );
}

/** Ring showing a share (e.g. machines up), with a value in the middle. */
export function Ring({ value, total, size = 56, label, color = '#10b981' }: { value: number; total: number; size?: number; label?: string; color?: string }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const share = total ? value / total : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} title={label}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={6} className="stroke-slate-100 dark:stroke-slate-800" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={6} stroke={color} strokeLinecap="round"
          strokeDasharray={`${c * share} ${c}`} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-xs font-bold tabular-nums text-slate-800 dark:text-slate-100">
        {total ? `${Math.round(share * 100)}%` : '—'}
      </span>
    </div>
  );
}
