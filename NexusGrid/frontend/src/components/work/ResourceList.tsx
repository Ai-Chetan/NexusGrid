import useSingleFlight from '@/hooks/useSingleFlight';
import NumberInput from '@/components/common/NumberInput';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Forward, Package, Pencil, Trash2, Wrench } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, resourcesApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn, formatRupees, timeAgo } from '@/lib/utils';
import StatusBadge from '@/components/common/StatusBadge';
import Modal from '@/components/common/Modal';
import EmptyState from '@/components/common/EmptyState';
import ErrorState from '@/components/common/ErrorState';
import { MachineLink } from '@/components/work/bits';
import { Pager, SearchBox, useHighlight, useListParams } from '@/components/work/ListControls';
import { RequestStatusModal, type RequestLike } from '@/components/work/WorkModals';
import type { PaginatedResponse, ResourceRequest } from '@/types';

function EditOwnRequest({ request, onClose }: { request: ResourceRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(request.resource_name);
  const [quantity, setQuantity] = useState(request.quantity);
  const [cost, setCost] = useState(Number(request.cost) ? request.cost : '');
  const [description, setDescription] = useState(request.description);
  const once = useSingleFlight();
  const mutation = useMutation({
    mutationFn: () => resourcesApi.update(request.resource_id, { resource_name: name, quantity, cost: Number(cost), description }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['requests'] }); toast.success('Request updated'); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not update')),
  });
  return (
    <Modal open onClose={onClose} title="Edit your request" size="sm">
      <div className="space-y-3">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} aria-label="What is needed" />
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="own-qty">Quantity</label>
            <NumberInput id="own-qty" min={1} max={100000} className="input" value={quantity} onChange={setQuantity} />
          </div>
          <div>
            <label className="label" htmlFor="own-cost">Approx. ₹ each</label>
            <input id="own-cost" type="number" min={0} step="0.01" className="input" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0" />
          </div>
        </div>
        <textarea className="input resize-none" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} aria-label="Why" />
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-primary flex-1" disabled={!name.trim() || !description.trim() || mutation.isPending} onClick={() => once(() => mutation.mutateAsync())}>Save</button>
        </div>
      </div>
    </Modal>
  );
}

const COLS = 'md:grid-cols-[minmax(0,1fr)_110px_120px_170px_118px]';
const COLS_INC = 'md:grid-cols-[minmax(0,1fr)_110px_120px_150px_96px]';

/**
 * What lab machines need.
 * queue "issues": raised by incharges to their assistant (including those forwarded since).
 * queue "admin": for the administrators to decide.
 */
export default function ResourceList({ queue }: { queue: 'issues' | 'admin' }) {
  const { isAdmin, isIncharge, canHandleRequests } = useAbilities();
  const qc = useQueryClient();
  const { get, set, highlight: linkTo } = useListParams({ status: isIncharge ? 'all' : 'Pending', sort: isIncharge ? 'newest' : 'oldest', time: 'all', search: '', page: '1' });
  const [decide, setDecide] = useState<RequestLike | null>(null);
  const [editTarget, setEditTarget] = useState<ResourceRequest | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ResourceRequest | null>(null);
  const page = Number(get('page')) || 1;
  const filters = { status: get('status'), sort: get('sort'), time: get('time'), search: get('search'), page, page_size: 20, highlight: linkTo, queue };

  const { data, isLoading, isError, refetch, dataUpdatedAt } = useQuery<PaginatedResponse<ResourceRequest>>({
    queryKey: ['requests', filters],
    queryFn: ({ signal }) => resourcesApi.list(filters, signal).then((r) => r.data),
    placeholderData: (prev) => prev,
  });
  const highlight = useHighlight(data?.results.map((r) => r.resource_id), 'highlight', data?.page);
  const remove = useMutation({
    mutationFn: (id: number) => resourcesApi.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['requests'] }); toast.success('Request deleted'); setDeleteTarget(null); },
    onError: (e) => toast.error(apiError(e, 'Could not delete')),
  });

  return (
    <div className="space-y-4">
      <div className="card p-3 flex flex-wrap gap-2 items-center mb-4">
        <SearchBox value={get('search')} onChange={(v) => set({ search: v })} placeholder="Search machine, lab, item" />
        <select className="input !w-auto" value={get('status')} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
          <option value="all">All statuses</option><option value="Pending">Pending</option><option value="Fulfilled">Fulfilled</option><option value="Denied">Denied</option>
        </select>
        <select className="input !w-auto" value={get('time')} onChange={(e) => set({ time: e.target.value })} aria-label="Requested">
          <option value="all">Any time</option><option value="today">Today</option><option value="week">Last 7 days</option><option value="month">Last 30 days</option>
        </select>
        <select className="input !w-auto" value={get('sort')} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
          <option value="oldest">Oldest first</option><option value="newest">Newest first</option>
        </select>
      </div>

      <div className="card overflow-hidden">
        {isError ? <ErrorState message="Could not load requests." onRetry={refetch} />
          : isLoading ? <p className="p-8 text-center text-sm text-slate-500">Loading…</p>
            : !data?.results.length ? <EmptyState icon={<Package className="w-7 h-7" />} title="No requests match" description="Try another status or time range." />
              : (
                <>
                  <div className={cn('tbl-head', isIncharge ? COLS_INC : COLS)}><span>Item & machine</span><span className="text-right">Cost</span><span>Status</span><span>{isIncharge ? 'Requested' : 'Requested by'}</span><span className="text-right">Actions</span></div>
                  <div>
                    {data.results.map((r) => {
                      const ageDays = Math.floor((dataUpdatedAt - new Date(r.requested_at).getTime()) / 864e5);
                      return (
                        <div key={r.resource_id} id={`row-${r.resource_id}`}
                          className={cn('tbl-row', isIncharge ? COLS_INC : COLS, highlight === r.resource_id && 'bg-amber-50 dark:bg-amber-900/20 animate-highlight-pulse')}>
                          <div className="min-w-0 flex-1 basis-60 md:basis-auto">
                            <p className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                              {r.resource_name} ×{r.quantity}
                              <span className="font-normal text-slate-500"> · <MachineLink itemId={r.system_item_id}>{r.system_host_name}</MachineLink> · {r.lab_name ?? 'No lab'}</span>
                            </p>
                            <p className="text-xs text-slate-500 line-clamp-2">{r.description}</p>
                            {r.forwarded && r.forwarded.by_username !== r.requested_by_username && (
                              <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1">
                                <Forward className="w-3 h-3 shrink-0" /> Sent to the administrators by {r.forwarded.by_username ?? 'the assistant'}{r.forwarded.note && `: ${r.forwarded.note}`}
                              </p>
                            )}
                            {r.provided && (
                              <p className="text-xs text-emerald-700 dark:text-emerald-400 mt-0.5 flex items-center gap-1">
                                <Wrench className="w-3 h-3" /> {r.provided.provided_by_username}: {r.provided.provision_summary}
                              </p>
                            )}
                          </div>
                          <span className="text-sm tabular-nums text-slate-700 dark:text-slate-300 md:text-right">
                            {formatRupees(r.line_total)}
                            {r.status !== 'Fulfilled' && r.line_total > 0 && <span className="block text-xs text-slate-500">approx.</span>}
                          </span>
                          <span><StatusBadge status={r.status} /></span>
                          <div className="text-xs text-slate-500 min-w-0">
                            {!isIncharge && <p className="truncate">by {r.requested_by_username}</p>}
                            <p className={cn(r.status === 'Pending' && ageDays >= 7 && 'text-amber-700 dark:text-amber-400')}>{timeAgo(r.requested_at)}</p>
                          </div>
                          <div className="flex items-center justify-end gap-1 ml-auto md:ml-0">
                            {canHandleRequests && (isAdmin || !r.forwarded) && (
                              <button className="btn-secondary !py-1 !px-2 text-xs"
                                onClick={() => setDecide({ id: r.resource_id, name: r.resource_name, host: r.system_host_name, status: r.status, quantity: r.quantity, cost: Number(r.cost), forwarded: !!r.forwarded })}>
                                {r.status === 'Pending' ? 'Decide' : 'Change'}
                              </button>
                            )}
                            {isIncharge && r.status === 'Pending' && (
                              <button className="btn-ghost !p-1.5" title="Edit" aria-label="Edit" onClick={() => setEditTarget(r)}><Pencil className="w-3.5 h-3.5" /></button>
                            )}
                            {(isIncharge || isAdmin) && (
                              <button className="btn-ghost !p-1.5 text-red-500" title="Delete" aria-label="Delete" onClick={() => setDeleteTarget(r)}><Trash2 className="w-3.5 h-3.5" /></button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <Pager page={data.page} totalPages={data.total_pages} count={data.count} onPage={(p) => set({ page: String(p) })} />
                </>
              )}
      </div>

      <RequestStatusModal request={decide} onClose={() => setDecide(null)} />
      {editTarget && <EditOwnRequest request={editTarget} onClose={() => setEditTarget(null)} />}
      {deleteTarget && (
        <Modal open onClose={() => setDeleteTarget(null)} title="Delete request?" size="sm">
          <p className="text-sm text-slate-600 dark:text-slate-400 mb-4"><strong>{deleteTarget.resource_name}</strong> will be removed permanently.</p>
          <div className="flex gap-2">
            <button className="btn-secondary flex-1" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn-danger flex-1" disabled={remove.isPending} onClick={() => remove.mutate(deleteTarget.resource_id)}>Delete</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
