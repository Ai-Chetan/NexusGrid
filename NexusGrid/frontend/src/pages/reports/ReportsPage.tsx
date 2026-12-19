import { Suspense, lazy, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { BarChart3 } from 'lucide-react';
import PageHeader from '@/components/common/PageHeader';
import { useAbilities } from '@/lib/access';
import { cn } from '@/lib/utils';
import MaintenanceSection from './MaintenanceSection';
import OversightSection from './OversightSection';
import PerformanceSection from './PerformanceSection';

// The chart-heavy estate overview is admin-only; assistants never download it.
const EstateSection = lazy(() => import('./EstateSection'));

type Tab = 'estate' | 'maintenance' | 'oversight' | 'performance';

export default function ReportsPage() {
  const { isAdmin } = useAbilities();
  const tabs: { id: Tab; label: string }[] = isAdmin
    ? [
      { id: 'estate', label: 'Estate trends' },
      { id: 'maintenance', label: 'Maintenance & cost' },
      { id: 'oversight', label: 'Staff & budget' },
      { id: 'performance', label: 'Staff performance' },
    ]
    : [
      { id: 'maintenance', label: 'Maintenance summary' },
      { id: 'oversight', label: 'My task sheet' },
      { id: 'performance', label: 'My performance' },
    ];
  // ?tab= opens a section directly (Home "Spent this month" goes to Staff & budget).
  const [params] = useSearchParams();
  const asked = params.get('tab');
  const [tab, setTab] = useState<Tab>(tabs.find((t) => t.id === asked)?.id ?? tabs[0].id);

  return (
    <div className="space-y-5 animate-fade-in">
      <PageHeader
        icon={BarChart3} tone="brand"
        title={isAdmin ? 'Reports' : 'My reports'}
        description={isAdmin
          ? 'Trends, replacement cost, budget, staff activity and performance, with PDF and CSV exports.'
          : 'Your maintenance work and task sheet for the labs you look after.'}
      />
      <div className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800/60 rounded-xl w-fit max-w-full overflow-x-auto" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={cn('px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap',
              tab === t.id ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-200')}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'estate' && isAdmin && (
        <Suspense fallback={<div className="card h-64 animate-pulse" />}><EstateSection /></Suspense>
      )}
      {tab === 'maintenance' && <MaintenanceSection />}
      {tab === 'oversight' && <OversightSection />}
      {tab === 'performance' && <PerformanceSection />}
    </div>
  );
}
