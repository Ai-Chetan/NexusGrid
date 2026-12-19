import useSingleFlight from '@/hooks/useSingleFlight';
import NumberInput from '@/components/common/NumberInput';
/**
 * Forms for filing and handling work: report an issue (a fault or a need),
 * update a fault's status, decide a request. Used by Home, Issues, Requests
 * and the Machine page so each action looks and behaves the same everywhere.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '@/components/common/Modal';
import { apiError, faultsApi, layoutApi, resourcesApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn } from '@/lib/utils';
import type { FaultStatus, ResourceStatus, SimpleSystem } from '@/types';

export const FAULT_STATUSES: { value: FaultStatus; label: string }[] = [
  { value: 'unaddressed', label: 'Unaddressed' },
  { value: 'in-progress', label: 'In progress' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'ignored', label: 'Ignored' },
];

/** Allowed next states (mirrors FAULT_TRANSITIONS on the server). */
export const FAULT_NEXT: Record<FaultStatus, FaultStatus[]> = {
  unaddressed: ['in-progress', 'scheduled', 'resolved', 'ignored'],
  'in-progress': ['scheduled', 'resolved', 'ignored'],
  scheduled: ['in-progress', 'resolved', 'ignored'],
  resolved: ['in-progress', 'unaddressed'],
  ignored: ['unaddressed', 'in-progress'],
};

export const REQUEST_NEXT: Record<ResourceStatus, ResourceStatus[]> = {
  Pending: ['Fulfilled', 'Denied'],
  Fulfilled: ['Pending', 'Denied'],
  Denied: ['Pending'],
};

export const RISK_LABELS = ['', '1 · Least severe', '2 · Low', '3 · Moderate', '4 · High', '5 · Critical'];

function invalidateWork(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['faults', 'requests', 'home', 'layout-view', 'system-work']) {
    qc.invalidateQueries({ queryKey: [key] });
  }
}

/** Lab → machine picker over the complete list of machines in my labs. */
const UNPLACED = '__unplaced__';
function MachinePicker({ value, onChange }: { value: number | ''; onChange: (id: number | '') => void }) {
  const [lab, setLab] = useState('');
  const { data: systems = [], isLoading } = useQuery<SimpleSystem[]>({
    queryKey: ['systems-list'],
    queryFn: () => layoutApi.getSystems(),
    staleTime: 5 * 60_000,
  });
  const labKey = (s: SimpleSystem) => s.lab_name ?? UNPLACED;
  const labs = useMemo(() => [...new Set(systems.map(labKey))].sort(), [systems]);
  const inLab = systems.filter((s) => labKey(s) === lab);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="label" htmlFor="pick-lab">Lab</label>
        <select id="pick-lab" className="input" value={lab} onChange={(e) => { setLab(e.target.value); onChange(''); }} disabled={isLoading}>
          <option value="">{isLoading ? 'Loading…' : 'Select lab…'}</option>
          {labs.map((l) => <option key={l} value={l}>{l === UNPLACED ? 'Not placed in a lab' : l}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="pick-machine">Machine</label>
        <select id="pick-machine" className="input" value={value} disabled={!lab}
          onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')}>
          <option value="">{lab ? `Select machine (${inLab.length})…` : 'Select a lab first'}</option>
          {inLab.map((s) => <option key={s.id} value={s.id}>{s.host_name}</option>)}
        </select>
      </div>
    </div>
  );
}

type FixedSystem = { id: number; host_name: string } | null;

function FaultForm({ systemId, showRisk, onClose }: { systemId: number | ''; showRisk: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [faultType, setFaultType] = useState('Hardware');
  const [risk, setRisk] = useState(3);
  const [description, setDescription] = useState('');
  const length = description.trim().length;
  const once = useSingleFlight();
  const mutation = useMutation({
    mutationFn: () => faultsApi.create({
      system_id: Number(systemId), fault_type: faultType, description: description.trim(),
      ...(showRisk ? { risk_factor: risk } : {}),
    }),
    onSuccess: () => { invalidateWork(qc); toast.success('Fault reported'); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not report the fault')),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); once(() => mutation.mutateAsync()); }}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="fault-type">Type</label>
          <select id="fault-type" className="input" value={faultType} onChange={(e) => setFaultType(e.target.value)}>
            <option>Hardware</option><option>Software</option><option>Network</option>
          </select>
        </div>
        {showRisk && (
          <div>
            <label className="label" htmlFor="fault-risk">Risk</label>
            <select id="fault-risk" className="input" value={risk} onChange={(e) => setRisk(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((r) => <option key={r} value={r}>{RISK_LABELS[r]}</option>)}
            </select>
          </div>
        )}
      </div>
      <div>
        <label className="label" htmlFor="fault-desc">What is wrong?</label>
        <textarea id="fault-desc" className="input resize-none" rows={4} value={description} onChange={(e) => setDescription(e.target.value)}
          placeholder="What you saw, when it started, what you tried" />
        {length > 0 && length < 10 && <p className="mt-1 text-xs text-amber-600">A little more detail, please (10+ characters).</p>}
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-danger flex-1" disabled={!systemId || length < 10 || mutation.isPending}>
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Report fault'}
        </button>
      </div>
    </form>
  );
}

function ResourceForm({ systemId, onClose }: { systemId: number | ''; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [cost, setCost] = useState('');
  const [description, setDescription] = useState('');
  const once = useSingleFlight();
  const mutation = useMutation({
    mutationFn: () => resourcesApi.create({ system_id: Number(systemId), resource_name: name.trim(), description: description.trim(), quantity, cost: Number(cost) }),
    onSuccess: () => { invalidateWork(qc); toast.success('Request raised'); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not raise the request')),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); once(() => mutation.mutateAsync()); }}>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="col-span-2">
          <label className="label" htmlFor="req-name">What is needed</label>
          <input id="req-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 8 GB RAM, keyboard" />
        </div>
        <div>
          <label className="label" htmlFor="req-qty">Quantity</label>
          <NumberInput id="req-qty" min={1} max={100000} className="input" value={quantity} onChange={setQuantity} />
        </div>
        <div>
          <label className="label" htmlFor="req-cost">Approx. ₹ each</label>
          <input id="req-cost" type="number" min={0} step="0.01" className="input" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="req-desc">Why</label>
        <textarea id="req-desc" className="input resize-none" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary flex-1" disabled={!systemId || !name.trim() || !description.trim() || mutation.isPending}>
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Raise request'}
        </button>
      </div>
    </form>
  );
}

export type IssueKind = 'fault' | 'resource';

const ISSUE_KINDS = [
  { id: 'fault', label: 'Something is broken', hint: 'A fault to be fixed' },
  { id: 'resource', label: 'Something is needed', hint: 'A part or supply for a machine' },
] as const;

function IssueForms({ kind: fixedKind, startWith, system, showRisk, onClose }: {
  kind?: IssueKind; startWith: IssueKind; system?: FixedSystem; showRisk: boolean; onClose: () => void;
}) {
  const [chosen, setChosen] = useState<IssueKind>(startWith);
  const [picked, setPicked] = useState<number | ''>('');
  const kind = fixedKind ?? chosen;
  const systemId = system?.id ?? picked;
  return (
    <div className="space-y-4">
      {!fixedKind && (
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Kind of issue">
          {ISSUE_KINDS.map((k) => (
            <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setChosen(k.id)}
              className={cn('text-left rounded-lg border px-3 py-2 transition-colors', kind === k.id
                ? 'border-brand-600 ring-1 ring-brand-600'
                : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600')}>
              <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">{k.label}</span>
              <span className="block text-xs text-slate-500">{k.hint}</span>
            </button>
          ))}
        </div>
      )}
      {!system && <MachinePicker value={picked} onChange={setPicked} />}
      {kind === 'fault'
        ? <FaultForm systemId={systemId} showRisk={showRisk} onClose={onClose} />
        : <ResourceForm systemId={systemId} onClose={onClose} />}
    </div>
  );
}

/**
 * Report something about a lab machine. Without `kind` the user first picks
 * broken or needed (Lab Incharge); both go to the lab's assistant.
 */
export function ReportIssueModal({ open, onClose, system, kind, startWith = 'fault', showRisk = false }: {
  open: boolean;
  onClose: () => void;
  /** Fixed machine (from the Machine page or a scanned code). */
  system?: FixedSystem;
  kind?: IssueKind;
  startWith?: IssueKind;
  /** Assistants set risk; incharges report and the assistant assesses. */
  showRisk?: boolean;
}) {
  const title = kind === 'fault' ? 'Report a fault' : kind === 'resource' ? 'Request a resource' : 'Report an issue';
  return (
    <Modal open={open} onClose={onClose} title={system ? `${title} · ${system.host_name}` : title} size="lg">
      <IssueForms kind={kind} startWith={startWith} system={system} showRisk={showRisk} onClose={onClose} />
    </Modal>
  );
}

export interface FaultLike { id: number; host: string; status: FaultStatus; risk: number }

/** Lab Assistant: move a fault along, set risk, record the fix. */
export function FaultStatusModal({ fault, onClose }: { fault: FaultLike | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<FaultStatus | ''>('');
  const [risk, setRisk] = useState<number | null>(null);
  const [summary, setSummary] = useState('');
  // The current status is offered last, so risk can be changed without moving the fault (not for resolved: that would re-record the fix).
  const next = fault ? [...FAULT_NEXT[fault.status], ...(fault.status === 'resolved' ? [] : [fault.status])] : [];
  const chosen = status || next[0] || '';
  const mutation = useMutation({
    mutationFn: () => faultsApi.update(fault!.id, {
      status: chosen, risk_factor: risk ?? fault!.risk, ...(chosen === 'resolved' ? { resolution_summary: summary.trim() } : {}),
    }),
    onSuccess: () => { invalidateWork(qc); toast.success('Fault updated'); close(); },
    onError: (e) => toast.error(apiError(e, 'Could not update the fault')),
  });
  const close = () => { setStatus(''); setRisk(null); setSummary(''); onClose(); };
  if (!fault) return null;
  return (
    <Modal open onClose={close} title={`Update fault · ${fault.host}`} size="sm">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
        <div>
          <label className="label" htmlFor="fs-status">Move to</label>
          <select id="fs-status" className="input" value={chosen} onChange={(e) => setStatus(e.target.value as FaultStatus)}>
            {next.map((s) => <option key={s} value={s}>{FAULT_STATUSES.find((x) => x.value === s)?.label}{s === fault.status ? ' (no change)' : ''}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="fs-risk">Risk</label>
          <select id="fs-risk" className="input" value={risk ?? fault.risk} onChange={(e) => setRisk(Number(e.target.value))}>
            {[1, 2, 3, 4, 5].map((r) => <option key={r} value={r}>{RISK_LABELS[r]}</option>)}
          </select>
        </div>
        {chosen === 'resolved' && (
          <div>
            <label className="label" htmlFor="fs-summary">How was it fixed?</label>
            <textarea id="fs-summary" className="input resize-none" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
        )}
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={close}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={!chosen || mutation.isPending || (chosen === 'resolved' && !summary.trim())}>
            {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export interface RequestLike { id: number; name: string; host: string; status: ResourceStatus; quantity: number; cost: number; forwarded?: boolean }

/** Admin / Lab Assistant: fulfil, deny or reopen a request (cost is recorded on fulfil). An assistant can also pass it on. */
export function RequestStatusModal({ request, onClose }: { request: RequestLike | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { isAssistant } = useAbilities();
  const [status, setStatus] = useState<ResourceStatus | 'forward' | ''>('');
  const [summary, setSummary] = useState('');
  const [quantity, setQuantity] = useState<number | null>(null);
  const [cost, setCost] = useState<string | null>(null);   // null = keep the requester's figure
  const next = request ? REQUEST_NEXT[request.status] : [];
  const canForward = isAssistant && request?.status === 'Pending' && !request.forwarded;
  const chosen = status || next[0] || '';
  const close = () => { setStatus(''); setSummary(''); setQuantity(null); setCost(null); onClose(); };
  const mutation = useMutation({
    mutationFn: (): Promise<unknown> => chosen === 'forward' ? resourcesApi.forward(request!.id, summary.trim()) : resourcesApi.update(request!.id, {
      status: chosen,
      ...(chosen === 'Fulfilled' ? {
        provision_summary: summary.trim(), quantity: quantity ?? request!.quantity, cost: Number(cost ?? request!.cost),
      } : {}),
    }),
    onSuccess: () => { invalidateWork(qc); toast.success(chosen === 'forward' ? 'Sent to the administrators' : 'Request updated'); close(); },
    onError: (e) => toast.error(apiError(e, 'Could not update the request')),
  });
  if (!request) return null;
  return (
    <Modal open onClose={close} title={`${request.name} · ${request.host}`} size="sm">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
        <div>
          <label className="label" htmlFor="rs-status">Decision</label>
          <select id="rs-status" className="input" value={chosen} onChange={(e) => setStatus(e.target.value as ResourceStatus | 'forward')}>
            {next.map((s) => <option key={s} value={s}>{s}</option>)}
            {canForward && <option value="forward">Forward to the administrators</option>}
          </select>
        </div>
        {chosen === 'forward' && (
          <div>
            <label className="label" htmlFor="rs-note">Note for the administrators (optional)</label>
            <textarea id="rs-note" className="input resize-none" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="e.g. not in stock, needs to be bought" />
          </div>
        )}
        {chosen === 'Fulfilled' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="rs-qty">Quantity</label>
                <NumberInput id="rs-qty" min={1} max={100000} className="input" value={quantity ?? request.quantity} onChange={setQuantity} />
              </div>
              <div>
                <label className="label" htmlFor="rs-cost">Final unit cost (₹)</label>
                <input id="rs-cost" type="number" min={0} step="0.01" className="input" value={cost ?? (request.cost || '')} onChange={(e) => setCost(e.target.value)} placeholder="0" />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="rs-summary">What was provided</label>
              <textarea id="rs-summary" className="input resize-none" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} />
            </div>
          </>
        )}
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={close}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={!chosen || mutation.isPending || (chosen === 'Fulfilled' && !summary.trim())}>
            {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
