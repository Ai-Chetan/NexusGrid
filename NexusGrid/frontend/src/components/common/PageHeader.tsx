import { cn } from '@/lib/utils';

export type Tone = 'brand' | 'red' | 'amber' | 'emerald' | 'violet' | 'sky' | 'slate';

export const TONE_TILE: Record<Tone, string> = {
  brand: 'from-brand-500 to-indigo-600 shadow-brand-500/30',
  red: 'from-rose-500 to-red-600 shadow-red-500/30',
  amber: 'from-amber-400 to-orange-500 shadow-amber-500/30',
  emerald: 'from-emerald-400 to-teal-600 shadow-emerald-500/30',
  violet: 'from-violet-500 to-fuchsia-600 shadow-violet-500/30',
  sky: 'from-sky-400 to-cyan-600 shadow-sky-500/30',
  slate: 'from-slate-500 to-slate-700 shadow-slate-500/30',
};

export function IconTile({ icon: Icon, tone = 'brand', size = 'md' }: { icon: React.ElementType; tone?: Tone; size?: 'sm' | 'md' | 'lg' }) {
  const dim = size === 'lg' ? 'w-12 h-12 rounded-2xl' : size === 'sm' ? 'w-8 h-8 rounded-lg' : 'w-10 h-10 rounded-xl';
  const icon = size === 'lg' ? 'w-6 h-6' : size === 'sm' ? 'w-4 h-4' : 'w-5 h-5';
  return (
    <span className={cn('inline-flex items-center justify-center shrink-0 bg-gradient-to-br text-white shadow-lg', dim, TONE_TILE[tone])}>
      <Icon className={icon} />
    </span>
  );
}

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  icon?: React.ElementType;
  tone?: Tone;
}

/** The one title of a page (the top bar does not repeat it on desktop). */
export default function PageHeader({ title, description, actions, icon, tone = 'brand' }: PageHeaderProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-6">
      <div className="flex items-center gap-4 min-w-0 flex-1">
        {icon && <IconTile icon={icon} tone={tone} size="lg" />}
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white truncate">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
