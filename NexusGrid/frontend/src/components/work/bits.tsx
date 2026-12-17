/** Small shared presentational pieces for work lists. */
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import type { Tone } from '@/components/common/PageHeader';
import type { AttentionReason } from '@/types';

export function RiskBadge({ risk }: { risk: number }) {
  const tone = risk >= 4 ? 'border-red-200 text-red-700 dark:border-red-900 dark:text-red-300'
    : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-400';
  return <span className={cn('inline-flex justify-center w-9 py-0.5 rounded-md border text-xs font-medium tabular-nums', tone)} title={`Risk ${risk} of 5`}>R{risk}</span>;
}

export function Age({ days, staleAfter }: { days: number | null; staleAfter?: number }) {
  if (days == null) return null;
  const stale = staleAfter != null && days >= staleAfter;
  return (
    <span className={cn('text-xs tabular-nums', stale ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-slate-500')} title={stale ? 'Waiting longer than usual' : undefined}>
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

/** Neutral chip; a small dot carries the severity. */
export function ReasonChip({ reason }: { reason: AttentionReason }) {
  const severe = reason === 'critical_faults' || reason === 'no_assistant';
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
      <span className={cn('w-1.5 h-1.5 rounded-full', severe ? 'bg-red-500' : 'bg-amber-500')} />{REASON_TEXT[reason]}
    </span>
  );
}

export function Section({ title, count, action, children, className }: {
  title: string; count?: number; action?: React.ReactNode; children: React.ReactNode; className?: string;
  icon?: React.ElementType; tone?: Tone;
}) {
  return (
    <section className={cn('card overflow-hidden flex flex-col', className)}>
      <header className="flex items-center justify-between gap-3 px-5 py-3 border-b border-slate-200 dark:border-slate-800">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100 min-w-0">
          <span className="truncate">{title}</span>
          {count != null && <span className="text-xs font-normal text-slate-500 tabular-nums">{count}</span>}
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

const STAT_VALUE: Record<'default' | 'warn' | 'bad' | 'good', string> = {
  default: 'text-slate-900 dark:text-white',
  warn: 'text-slate-900 dark:text-white',
  bad: 'text-red-600 dark:text-red-400',
  good: 'text-slate-900 dark:text-white',
};

/** A number and what it means. Only a problem worth acting on turns red. */
export function Stat({ label, value, sub, tone = 'default', to, icon: Icon }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'default' | 'warn' | 'bad' | 'good'; to?: string; icon?: React.ElementType;
}) {
  const body = (
    <div className={cn('card p-4 h-full transition-colors', to && 'hover:border-slate-300 dark:hover:border-slate-700')}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-slate-500">{label}</p>
        {Icon && <Icon className="w-4 h-4 text-slate-400" />}
      </div>
      <p className={cn('text-2xl font-semibold tabular-nums mt-1', STAT_VALUE[tone])}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-1 leading-relaxed">{sub}</p>}
    </div>
  );
  return to ? <Link to={to} className="block h-full">{body}</Link> : body;
}

/** Tabs that live in the URL (?tab=). Switching drops the other tab's filters. */
export function TabLinks({ tabs, active }: { tabs: { id: string; label: string }[]; active: string }) {
  return (
    <nav className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800/60 rounded-xl w-fit max-w-full overflow-x-auto">
      {tabs.map((t) => (
        <Link key={t.id} to={`?tab=${t.id}`} replace aria-current={t.id === active ? 'page' : undefined}
          className={cn('px-4 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors',
            t.id === active ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-200')}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
