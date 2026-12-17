/**
 * Requests decided by the administrators: equipment staff want for their own
 * official use, and lab resources assistants asked for or passed on.
 */
import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Package, Plus } from 'lucide-react';
import { useAbilities } from '@/lib/access';
import PageHeader from '@/components/common/PageHeader';
import { TabLinks } from '@/components/work/bits';
import ResourceList from '@/components/work/ResourceList';
import { ReportIssueModal } from '@/components/work/WorkModals';
import { EquipmentFormModal } from './EquipmentModals';
import EquipmentList from './EquipmentList';

const TABS = [{ id: 'equipment', label: 'Equipment for staff' }, { id: 'lab', label: 'Lab resources' }];

export default function RequestsPage() {
  const { isAdmin, isIncharge } = useAbilities();
  const [params] = useSearchParams();
  const [formOpen, setFormOpen] = useState(false);
  // Incharges raise lab needs as issues, so they only have the equipment list here.
  const tab = !isIncharge && params.get('tab') === 'lab' ? 'lab' : 'equipment';

  // Notifications stored before this page was split link here without a tab; they are about lab needs.
  const highlight = params.get('highlight');
  if (highlight && !params.get('tab')) return <Navigate to={`/app/issues?tab=needs&highlight=${highlight}`} replace />;

  return (
    <div className="space-y-4 animate-fade-in">
      <PageHeader
        icon={Package} tone="sky"
        title={isAdmin ? 'Requests' : 'My requests'}
        description={isAdmin ? 'Equipment staff ask for themselves, and lab resources assistants cannot supply.'
          : 'Ask the administrators for a laptop, desktop or component for your official work.'}
        actions={isAdmin ? undefined : (
          <button className="btn-primary" onClick={() => setFormOpen(true)}>
            <Plus className="w-4 h-4" /> {tab === 'lab' ? 'Request resource' : 'Request equipment'}
          </button>
        )}
      />
      {!isIncharge && <TabLinks tabs={TABS} active={tab} />}
      {tab === 'lab' ? <ResourceList queue="admin" /> : <EquipmentList />}
      <ReportIssueModal kind="resource" open={formOpen && tab === 'lab'} onClose={() => setFormOpen(false)} />
      {formOpen && tab === 'equipment' && <EquipmentFormModal onClose={() => setFormOpen(false)} />}
    </div>
  );
}
