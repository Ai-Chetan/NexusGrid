import { Activity, Settings, Shield } from 'lucide-react';
import PageHeader, { IconTile } from '@/components/common/PageHeader';
import MonitoringConfigPanel from './MonitoringConfigPanel';
import PrivilegesConfigPanel from './PrivilegesConfigPanel';

/** Administrator: estate-wide thresholds and assignment limits, both on one page. */
export default function SettingsPage() {
  return (
    <div className="animate-fade-in">
      <PageHeader icon={Settings} tone="slate" title="Settings" description="Monitoring thresholds and lab assignment limits for the whole estate." />
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        <section className="space-y-3">
          <h2 className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><IconTile icon={Activity} tone="emerald" size="sm" />Monitoring</h2>
          <MonitoringConfigPanel />
        </section>
        <section className="space-y-3">
          <h2 className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><IconTile icon={Shield} tone="violet" size="sm" />Assignment limits</h2>
          <PrivilegesConfigPanel />
        </section>
      </div>
    </div>
  );
}
