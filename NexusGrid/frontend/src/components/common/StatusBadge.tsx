import { cn } from '@/lib/utils';

/** Neutral badge; the dot carries the meaning (red = needs action, amber = in hand, green = done). */
const DOT: Record<string, string> = {
  unaddressed: 'bg-red-500',
  'in-progress': 'bg-amber-500',
  scheduled: 'bg-sky-500',
  resolved: 'bg-emerald-500',
  ignored: 'bg-slate-300',
  Pending: 'bg-amber-500',
  Fulfilled: 'bg-emerald-500',
  Denied: 'bg-slate-400',
  Submitted: 'bg-sky-500',
  Approved: 'bg-emerald-500',
  Issued: 'bg-emerald-500',
  Rejected: 'bg-slate-400',
  pending: 'bg-amber-500',
  sent: 'bg-sky-500',
  done: 'bg-emerald-500',
  failed: 'bg-red-500',
  active: 'bg-emerald-500',
  inactive: 'bg-slate-300',
  'non-functional': 'bg-red-500',
};

export default function StatusBadge({ status, text, className }: { status: string; text?: string; className?: string }) {
  const label = text ?? status.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <span className={cn('inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap', className)}>
      <span className={cn('w-1.5 h-1.5 rounded-full', DOT[status] ?? 'bg-slate-300')} />{label}
    </span>
  );
}
