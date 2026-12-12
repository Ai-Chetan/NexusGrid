/** Small shared presentational pieces for work lists. */
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { IconTile, type Tone } from '@/components/common/PageHeader';
import type { AttentionReason } from '@/types';

export function RiskBadge({ risk }: { risk: number }) {
  const tone = risk >= 5 ? 'bg-red-600 text-white border-red-600'
    : risk >= 4 ? 'bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-900/40 dark:text-orange-200 dark:border-orange-800'
      : risk >= 3 ? 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/40 dark:text-amber-200 dark:border-amber-800'
        : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  return <span className={cn('badge tabular-nums', tone)} title={`Risk ${risk} of 5`}>R{risk}</span>;
}

export function Age({ days, staleAfter }: { days: number | null; staleAfter?: number }) {
  if (days == null) return null;
  const stale = staleAfter != null && days >= staleAfter;
  return (
    <span className={cn('text-xs tabular-nums', stale ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-500')}>
      {days === 0 ? 'today' : `${days}d`}
    </span>
  );
}

const REASON_TEXT: Record<AttentionReason, string> = {
  no_assistant: 'No assistant',
  no_incharge: 'No incharge',
  critical_faults: 'Critical faults',
  stale_work: 'Stale work',
  many_offline: 'Many offline',
};

export function ReasonChip({ reason }: { reason: AttentionReason }) {
  const tone = reason === 'critical_faults' || reason === 'no_assistant'
    ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
    : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900';
  return <span className={cn('badge', tone)}>{REASON_TEXT[reason]}</span>;
}

export function Section({ title, count, action, children, className, icon: Icon, tone = 'brand' }: {
  title: string; count?: number; action?: React.ReactNode; children: React.ReactNode; className?: string;
  icon?: React.ElementType; tone?: Tone;
}) {
  return (
    <section className={cn('card overflow-hidden flex flex-col', className)}>
      <header className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
        <h2 className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 min-w-0">
          {Icon && <IconTile icon={Icon} tone={tone} size="sm" />}
          <span className="truncate">{title}</span>
          {count != null && <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">{count}</span>}
        </h2>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-5 py-8 text-sm text-slate-500 text-center">{children}</p>;
}

export function MachineLink({ itemId, children }: { itemId: number | null; children: React.ReactNode }) {
  if (!itemId) return <>{children}</>;
  return <Link to={`/app/system/${itemId}`} className="hover:text-brand-600 dark:hover:text-brand-400 hover:underline underline-offset-2">{children}</Link>;
}

const STAT_ACCENT: Record<'default' | 'warn' | 'bad' | 'good', { value: string; tone: Tone; glow: string }> = {
  default: { value: 'text-slate-900 dark:text-white', tone: 'brand', glow: 'from-brand-500/10' },
  warn: { value: 'text-amber-600 dark:text-amber-400', tone: 'amber', glow: 'from-amber-500/10' },
  bad: { value: 'text-red-600 dark:text-red-400', tone: 'red', glow: 'from-red-500/10' },
  good: { value: 'text-emerald-600 dark:text-emerald-400', tone: 'emerald', glow: 'from-emerald-500/10' },
};

export function Stat({ label, value, sub, tone = 'default', to, icon }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'default' | 'warn' | 'bad' | 'good'; to?: string; icon?: React.ElementType;
}) {
  const a = STAT_ACCENT[tone];
  const body = (
    <div className={cn('card relative overflow-hidden p-5 h-full transition-all', to && 'hover:-translate-y-0.5 hover:shadow-lg')}>
      <div className={cn('absolute inset-0 bg-gradient-to-br to-transparent pointer-events-none', a.glow)} />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
          <p className={cn('text-3xl font-bold tabular-nums mt-2 leading-none', a.value)}>{value}</p>
        </div>
        {icon && <IconTile icon={icon} tone={a.tone} />}
      </div>
      {sub && <p className="relative text-xs text-slate-500 mt-3 leading-relaxed">{sub}</p>}
    </div>
  );
  return to ? <Link to={to} className="block h-full">{body}</Link> : body;
}
