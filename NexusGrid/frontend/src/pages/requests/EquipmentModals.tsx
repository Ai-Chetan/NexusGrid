import useSingleFlight from '@/hooks/useSingleFlight';
import NumberInput from '@/components/common/NumberInput';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, equipmentApi } from '@/lib/api';
import { formatRupees } from '@/lib/utils';
import Modal from '@/components/common/Modal';
import type { EquipmentCategory, EquipmentInput, EquipmentRequest, EquipmentStatus } from '@/types';
import { commonNext, statusLabel } from './equipment';

const CATEGORIES: EquipmentCategory[] = ['Laptop', 'Desktop', 'Component', 'Other'];

function invalidate(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['equipment', 'home']) qc.invalidateQueries({ queryKey: [key] });
}

/** Staff: ask for equipment for official use, or change a request that is still pending. */
export function EquipmentFormModal({ request, onClose }: { request?: EquipmentRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<EquipmentInput>({
    category: request?.category ?? 'Laptop',
    item_name: request?.item_name ?? '',
    quantity: request?.quantity ?? 1,
    cost: Number(request?.cost) ? request!.cost : '',
    reason: request?.reason ?? '',
    job_domain: request?.job_domain ?? '',
    job_details: request?.job_details ?? '',
    configuration: request?.configuration ?? '',
    brand: request?.brand ?? '',
    reference_url: request?.reference_url ?? '',
  });
  const set = (patch: Partial<EquipmentInput>) => setForm((f) => ({ ...f, ...patch }));
  const itemRequired = form.category === 'Component' || form.category === 'Other';
  const once = useSingleFlight();
  const mutation = useMutation({
    mutationFn: () => {
      const url = form.reference_url.trim();
      // People paste "www.shop.com/..."; the server wants a full address.
      const data = { ...form, cost: form.cost || '0', reference_url: url && !/^[a-z]+:/i.test(url) ? `https://${url}` : url };
      return request ? equipmentApi.update(request.id, data) : equipmentApi.create(data);
    },
    onSuccess: () => { invalidate(qc); toast.success(request ? 'Request updated' : 'Request sent to the administrators'); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not save the request')),
  });
  const invalid = !form.reason.trim() || !form.job_domain.trim() || (itemRequired && !form.item_name.trim());
  return (
    <Modal open onClose={onClose} title={request ? 'Change your request' : 'Request equipment for official use'} size="xl">
      <form onSubmit={(e) => { e.preventDefault(); once(() => mutation.mutateAsync()); }}>
        <div className="space-y-4 max-h-[65vh] overflow-y-auto px-1 -mx-1 pb-1">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="label" htmlFor="eq-category">What</label>
              <select id="eq-category" className="input" value={form.category} onChange={(e) => set({ category: e.target.value as EquipmentCategory })}>
                {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div className="order-last col-span-2 sm:order-none">
              <label className="label" htmlFor="eq-item">{itemRequired ? 'Which item' : 'Model or type (optional)'}</label>
              <input id="eq-item" className="input" maxLength={200} value={form.item_name} onChange={(e) => set({ item_name: e.target.value })}
                placeholder={itemRequired ? 'e.g. 16 GB DDR4 RAM' : 'e.g. 14-inch, lightweight'} />
            </div>
            <div>
              <label className="label" htmlFor="eq-qty">Quantity</label>
              <NumberInput id="eq-qty" min={1} max={1000} className="input" value={form.quantity} onChange={(quantity) => set({ quantity })} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="eq-reason">Why do you need it?</label>
            <textarea id="eq-reason" className="input resize-none" rows={3} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="label" htmlFor="eq-domain">Job domain</label>
              <input id="eq-domain" className="input" maxLength={200} value={form.job_domain} onChange={(e) => set({ job_domain: e.target.value })}
                placeholder="e.g. Teaching, Networks lab" />
            </div>
            <div>
              <label className="label" htmlFor="eq-brand">Preferred brand (optional)</label>
              <input id="eq-brand" className="input" maxLength={200} value={form.brand} onChange={(e) => set({ brand: e.target.value })} placeholder="e.g. Dell or Lenovo" />
            </div>
            <div>
              <label className="label" htmlFor="eq-cost">Approx. ₹ each (optional)</label>
              <input id="eq-cost" type="number" min={0} step="0.01" className="input" value={form.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="0" />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="eq-details">Job details (optional)</label>
            <textarea id="eq-details" className="input resize-none" rows={2} value={form.job_details} onChange={(e) => set({ job_details: e.target.value })}
              placeholder="What you will use it for" />
          </div>
          <div>
            <label className="label" htmlFor="eq-config">System configuration (optional)</label>
            <textarea id="eq-config" className="input resize-none" rows={2} value={form.configuration} onChange={(e) => set({ configuration: e.target.value })}
              placeholder="e.g. Core i5, 16 GB RAM, 512 GB SSD" />
          </div>
          <div>
            <label className="label" htmlFor="eq-url">Link to the product (optional)</label>
            <input id="eq-url" className="input" inputMode="url" maxLength={490} value={form.reference_url} onChange={(e) => set({ reference_url: e.target.value })} placeholder="https://" />
          </div>
        </div>
        <div className="flex gap-2 pt-4">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={invalid || mutation.isPending}>
            {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : request ? 'Save' : 'Send request'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Admin: move one or many requests along. Every requester is notified, with the note. */
export function EquipmentStatusModal({ rows, onClose, onDone }: { rows: EquipmentRequest[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const next = commonNext(rows);
  const [status, setStatus] = useState<EquipmentStatus>(next[0]);
  const [note, setNote] = useState('');
  const [costs, setCosts] = useState<Record<number, string>>(() => Object.fromEntries(rows.map((r) => [r.id, Number(r.cost) ? r.cost : ''])));
  // Nothing is bought for a request that is refused or put back.
  const askCost = status !== 'Rejected' && status !== 'Pending';
  const total = rows.reduce((sum, r) => sum + Number(costs[r.id]) * r.quantity, 0);
  const mutation = useMutation({
    mutationFn: () => equipmentApi.setStatus(rows.map((r) => r.id), status, note.trim(),
      askCost ? Object.fromEntries(rows.map((r) => [r.id, costs[r.id] || '0'])) : {}),
    onSuccess: () => { invalidate(qc); toast.success(rows.length === 1 ? 'Request updated' : `${rows.length} requests updated`); onDone(); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not update')),
  });
  const noteRequired = status === 'Rejected';
  return (
    <Modal open onClose={onClose} title={rows.length === 1 ? `${rows[0].title} · ${rows[0].requested_by_username}` : `Update ${rows.length} requests`} size="sm">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
        <div>
          <label className="label" htmlFor="es-status">Move to</label>
          <select id="es-status" className="input" value={status} onChange={(e) => setStatus(e.target.value as EquipmentStatus)}>
            {next.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
          </select>
        </div>
        {askCost && (
          <fieldset>
            <legend className="label">{status === 'Issued' ? 'Final cost each (₹)' : 'Cost each (₹)'}</legend>
            <div className="space-y-2 max-h-52 overflow-y-auto px-1 -mx-1 py-0.5">
              {rows.map((r) => (
                <div key={r.id} className="flex items-center gap-3">
                  <label htmlFor={`es-cost-${r.id}`} className="flex-1 min-w-0 text-xs text-slate-600 dark:text-slate-400 truncate">
                    {r.title} ×{r.quantity}{rows.length > 1 && ` · ${r.requested_by_username}`}
                  </label>
                  <input id={`es-cost-${r.id}`} type="number" min={0} step="0.01" placeholder="0" className="input !w-32 text-right tabular-nums"
                    value={costs[r.id]} onChange={(e) => setCosts((c) => ({ ...c, [r.id]: e.target.value }))} />
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Total {formatRupees(total)}. {status === 'Issued' ? 'This is added to the budget as spent.' : 'Shown in the budget as expected until it is issued.'}
            </p>
          </fieldset>
        )}
        <div>
          <label className="label" htmlFor="es-note">{noteRequired ? 'Reason for rejecting' : 'Note (optional)'}</label>
          <textarea id="es-note" className="input resize-none" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">{rows.length === 1 ? 'The staff member is notified and sees this note.' : 'Each staff member is notified and sees this note.'}</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={!status || (noteRequired && !note.trim()) || mutation.isPending}>
            {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
