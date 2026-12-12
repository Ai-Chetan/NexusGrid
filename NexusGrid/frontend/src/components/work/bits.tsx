/** Small shared presentational pieces for work lists. */
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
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

export function Section({ title, count, action, children, className }: {
  title: string; count?: number; action?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <section className={cn('card overflow-hidden', className)}>
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-100 dark:border-slate-700/60">
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
          {title}{count != null && <span className="ml-2 text-slate-400 font-normal tabular-nums">{count}</span>}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-6 text-sm text-slate-500 text-center">{children}</p>;
}

export function MachineLink({ itemId, children }: { itemId: number | null; children: React.ReactNode }) {
  if (!itemId) return <>{children}</>;
  return <Link to={`/app/system/${itemId}`} className="hover:text-brand-600 hover:underline">{children}</Link>;
}

export function Stat({ label, value, sub, tone = 'default', to }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'default' | 'warn' | 'bad' | 'good'; to?: string;
}) {
  const color = { default: 'text-slate-900 dark:text-slate-100', warn: 'text-amber-600 dark:text-amber-400', bad: 'text-red-600 dark:text-red-400', good: 'text-emerald-600 dark:text-emerald-400' }[tone];
  const body = (
    <div className="card p-4 h-full hover:shadow-md transition-shadow">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={cn('text-2xl font-bold tabular-nums mt-1', color)}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
    </div>
  );
  return to ? <Link to={to} className="block h-full">{body}</Link> : body;
}
