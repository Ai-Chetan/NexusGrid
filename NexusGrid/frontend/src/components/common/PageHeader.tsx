import { cn } from '@/lib/utils';

export type Tone = 'brand' | 'red' | 'amber' | 'emerald' | 'violet' | 'sky' | 'slate';

/**
 * Icon tiles are deliberately neutral: colour is reserved for status
 * (red / amber / green), not decoration. `tone` is accepted for call-site
 * compatibility and ignored.
 */
export function IconTile({ icon: Icon, size = 'md' }: { icon: React.ElementType; tone?: Tone; size?: 'sm' | 'md' | 'lg' }) {
  const dim = size === 'lg' ? 'w-10 h-10 rounded-lg' : size === 'sm' ? 'w-7 h-7 rounded-md' : 'w-9 h-9 rounded-lg';
  const icon = size === 'lg' ? 'w-5 h-5' : size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  return (
    <span className={cn('inline-flex items-center justify-center shrink-0 bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700', dim)}>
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
export default function PageHeader({ title, description, actions, icon }: PageHeaderProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-6">
      <div className="flex items-center gap-4 min-w-0 flex-1">
        {icon && <IconTile icon={icon} size="lg" />}
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white truncate">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
