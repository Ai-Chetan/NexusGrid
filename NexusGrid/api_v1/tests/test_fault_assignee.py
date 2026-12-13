from .base import ScopedFixture

URL = '/api/v1/faults/'


class FaultAssignedToTests(ScopedFixture):
    def test_list_names_the_labs_current_assistants(self):
        rows = {r['fault_id']: r for r in self.client_for(self.admin).get(URL, {'status': 'all'}).data['results']}
        self.assertEqual(rows[self.fault_a1.fault_id]['assigned_to'], ['asst_a'])
        self.assertEqual(rows[self.fault_b1.fault_id]['assigned_to'], ['asst_b'])
        self.assertEqual(rows[self.fault_a2.fault_id]['assigned_to'], [])   # LabA2 has no assistant

    def test_ended_assignment_no_longer_counts(self):
        from datetime import date
        from system_layout.models import LabAssignment
        LabAssignment.objects.filter(user=self.asst).update(end_date=date(2000, 1, 1))
        rows = {r['fault_id']: r for r in self.client_for(self.admin).get(URL, {'status': 'all'}).data['results']}
        self.assertEqual(rows[self.fault_a1.fault_id]['assigned_to'], [])
