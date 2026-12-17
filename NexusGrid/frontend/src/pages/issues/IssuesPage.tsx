/**
 * Issues with lab machines, handled by the lab's assistant: what is broken
 * (faults) and what is needed (resource requests raised by incharges).
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Plus } from 'lucide-react';
import { useAbilities } from '@/lib/access';
import PageHeader from '@/components/common/PageHeader';
import { TabLinks } from '@/components/work/bits';
import ResourceList from '@/components/work/ResourceList';
import { ReportIssueModal } from '@/components/work/WorkModals';
import FaultList from './FaultList';

const TABS = [{ id: 'faults', label: 'Faults' }, { id: 'needs', label: 'Resources needed' }];

export default function IssuesPage() {
  const { isAdmin, isAssistant, isIncharge, canReport } = useAbilities();
  const [params] = useSearchParams();
  const [reportOpen, setReportOpen] = useState(false);
  const tab = params.get('tab') === 'needs' ? 'needs' : 'faults';

  return (
    <div className="space-y-4 animate-fade-in">
      <PageHeader
        icon={AlertTriangle} tone="red"
        title={isIncharge ? 'My issues' : 'Issues'}
        description={isAdmin ? 'Everything reported about lab machines. Assistants handle it; you watch for stale and unstaffed work.'
          : isAssistant ? 'What is broken or needed in your labs.' : 'What you reported to your lab assistants, and where it is.'}
        actions={canReport ? (
          <button className="btn-danger" onClick={() => setReportOpen(true)}><Plus className="w-4 h-4" /> {isIncharge ? 'Report an issue' : 'Report fault'}</button>
        ) : undefined}
      />
      <TabLinks tabs={TABS} active={tab} />
      {tab === 'faults' ? <FaultList /> : <ResourceList queue="issues" />}
      <ReportIssueModal open={reportOpen} onClose={() => setReportOpen(false)}
        kind={isAssistant ? 'fault' : undefined} startWith={tab === 'needs' ? 'resource' : 'fault'} showRisk={isAssistant} />
    </div>
  );
}
