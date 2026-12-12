import PageHeader from '@/components/common/PageHeader';
import MonitoringConfigPanel from './MonitoringConfigPanel';
import PrivilegesConfigPanel from './PrivilegesConfigPanel';

/** Administrator: estate-wide thresholds and assignment limits, both on one page. */
export default function SettingsPage() {
  return (
    <div className="space-y-6 animate-fade-in max-w-4xl">
      <PageHeader title="Settings" description="Monitoring thresholds and lab assignment limits for the whole estate." />
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">Monitoring</h2>
        <MonitoringConfigPanel />
      </section>
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">Assignment limits</h2>
        <PrivilegesConfigPanel />
      </section>
    </div>
  );
}
