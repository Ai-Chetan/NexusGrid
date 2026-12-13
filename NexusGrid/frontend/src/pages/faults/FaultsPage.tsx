import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Flag, Pencil, Plus, Star, Trash2, UserX, Wrench } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, faultsApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn, timeAgo } from '@/lib/utils';
import PageHeader from '@/components/common/PageHeader';
import StatusBadge from '@/components/common/StatusBadge';
import Modal from '@/components/common/Modal';
import EmptyState from '@/components/common/EmptyState';
import ErrorState from '@/components/common/ErrorState';
import { MachineLink, RiskBadge } from '@/components/work/bits';
import { Pager, SearchBox, useHighlight, useListParams } from '@/components/work/ListControls';
import { FAULT_STATUSES, FaultStatusModal, ReportFaultModal, type FaultLike } from '@/components/work/WorkModals';
import type { FaultReport, PaginatedResponse } from '@/types';

function EditOwnFault({ fault, onClose }: { fault: FaultReport | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [description, setDescription] = useState(fault?.description ?? '');
  const [faultType, setFaultType] = useState<string>(fault?.fault_type ?? 'Hardware');
  const mutation = useMutation({
    mutationFn: () => faultsApi.update(fault!.fault_id, { description, fault_type: faultType }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['faults'] }); toast.success('Fault updated'); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not update')),
  });
  if (!fault) return null;
  return (
    <Modal open onClose={onClose} title={`Edit your report · ${fault.system_host_name}`} size="sm">
      <div className="space-y-4">
        <select className="input" value={faultType} onChange={(e) => setFaultType(e.target.value)} aria-label="Type">
          <option>Hardware</option><option>Software</option><option>Network</option>
        </select>
        <textarea className="input resize-none" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} aria-label="Description" />
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-primary flex-1" disabled={!description.trim() || mutation.isPending} onClick={() => mutation.mutate()}>Save</button>
        </div>
      </div>
    </Modal>
  );
}

function Stars({ value, onChange, size = 'w-3.5 h-3.5' }: { value: number; onChange?: (v: number) => void; size?: string }) {
  return (
    <span className="inline-flex items-center gap-0.5" role={onChange ? 'radiogroup' : undefined} aria-label={`${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const icon = <Star className={cn(size, n <= value ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-600')} />;
        return onChange ? (
          <button key={n} type="button" role="radio" aria-checked={n === value} aria-label={`${n} star${n > 1 ? 's' : ''}`}
            className="p-0.5 rounded hover:scale-110 transition-transform" onClick={() => onChange(n)}>{icon}</button>
        ) : <span key={n}>{icon}</span>;
      })}
    </span>
  );
}

const RATING_HINT = ['', 'Not fixed properly', 'Poor', 'Acceptable', 'Good', 'Excellent'];

/** Lab Incharge rates the fix of a fault they reported, or files a complaint about it. */
function RateFix({ fault, onClose }: { fault: FaultReport; onClose: () => void }) {
  const qc = useQueryClient();
  const [rating, setRating] = useState(fault.feedback?.rating ?? 0);
  const [comment, setComment] = useState(fault.feedback?.comment ?? '');
  const [complaint, setComplaint] = useState(fault.feedback?.is_complaint ?? false);
  const mutation = useMutation({
    mutationFn: () => faultsApi.rate(fault.fault_id, { rating, comment, is_complaint: complaint }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['faults'] });
      toast.success(complaint ? 'Complaint sent to the administrators' : 'Thanks, your rating was saved');
      onClose();
    },
    onError: (e) => toast.error(apiError(e, 'Could not save rating')),
  });
  const invalid = !rating || (complaint && !comment.trim());
  return (
    <Modal open onClose={onClose} title={`Rate the fix · ${fault.system_host_name}`} size="sm">
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Fixed by <strong>{fault.resolved?.resolved_by_username}</strong>
          {fault.resolved?.resolution_summary && <>: {fault.resolved.resolution_summary}</>}
        </p>
        <div>
          <Stars value={rating} onChange={setRating} size="w-7 h-7" />
          <p className="text-xs text-slate-500 mt-1 h-4">{RATING_HINT[rating]}</p>
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input type="checkbox" className="mt-0.5" checked={complaint} onChange={(e) => setComplaint(e.target.checked)} />
          <span>File a complaint. The administrators are told, and it counts against the assistant's score.</span>
        </label>
        <textarea className="input resize-none" rows={3} value={comment} onChange={(e) => setComment(e.target.value)}
          placeholder={complaint ? 'What was wrong with the fix? (required)' : 'Comment (optional)'} aria-label="Comment" />
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className={cn('flex-1', complaint ? 'btn-danger' : 'btn-primary')} disabled={invalid || mutation.isPending}
            onClick={() => mutation.mutate()}>{complaint ? 'Send complaint' : 'Save rating'}</button>
        </div>
      </div>
    </Modal>
  );
}

const COLS = 'md:grid-cols-[52px_minmax(0,1fr)_130px_170px_112px]';
/** Admins also see who the fault is assigned to. */
const ADMIN_COLS = 'md:grid-cols-[52px_minmax(0,1fr)_130px_150px_150px_112px]';

export default function FaultsPage() {
  const { isAdmin, isAssistant, isIncharge, canReport, canHandleFaults } = useAbilities();
  const qc = useQueryClient();
  const { get, set } = useListParams({ status: isIncharge ? 'all' : 'open', sort: isAssistant ? 'risk' : 'newest', time: 'all', search: '', page: '1' });
  const [reportOpen, setReportOpen] = useState(false);
  const [statusTarget, setStatusTarget] = useState<FaultLike | null>(null);
  const [editTarget, setEditTarget] = useState<FaultReport | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FaultReport | null>(null);
  const [rateTarget, setRateTarget] = useState<FaultReport | null>(null);
  const page = Number(get('page')) || 1;
  const filters = { status: get('status'), sort: get('sort'), time: get('time'), search: get('search'), page, page_size: 20 };

  const { data, isLoading, isError, refetch, dataUpdatedAt } = useQuery<PaginatedResponse<FaultReport>>({
    queryKey: ['faults', filters],
    queryFn: ({ signal }) => faultsApi.list(filters, signal).then((r) => r.data),
    placeholderData: (prev) => prev,
  });
  const highlight = useHighlight(data?.results.map((f) => f.fault_id));
  const cols = isAdmin ? ADMIN_COLS : COLS;

  const remove = useMutation({
    mutationFn: (id: number) => faultsApi.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['faults'] }); toast.success('Fault deleted'); setDeleteTarget(null); },
    onError: (e) => toast.error(apiError(e, 'Could not delete')),
  });

  const title = isIncharge ? 'My faults' : 'Faults';
  const description = isAdmin ? 'Every fault in the estate. Assistants progress them; you watch for stale and unstaffed work.'
    : isAssistant ? 'Faults in your labs, and any you reported.' : 'Faults you reported and where they are.';

  return (
    <div className="space-y-4 animate-fade-in">
      <PageHeader title={title} description={description} icon={AlertTriangle} tone="red"
        actions={canReport ? <button className="btn-danger" onClick={() => setReportOpen(true)}><Plus className="w-4 h-4" /> Report fault</button> : undefined} />

      <div className="card p-3 flex flex-wrap gap-2 items-center mb-4">
        <SearchBox value={get('search')} onChange={(v) => set({ search: v })} placeholder="Search machine, lab, type, text" />
        <select className="input !w-auto" value={get('status')} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
          <option value="open">Open</option>
          <option value="all">All statuses</option>
          {FAULT_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <select className="input !w-auto" value={get('time')} onChange={(e) => set({ time: e.target.value })} aria-label="Reported">
          <option value="all">Any time</option><option value="today">Today</option><option value="week">Last 7 days</option><option value="month">Last 30 days</option>
        </select>
        <select className="input !w-auto" value={get('sort')} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
          <option value="risk">Most urgent</option><option value="newest">Newest</option><option value="oldest">Oldest</option>
        </select>
      </div>

      <div className="card overflow-hidden">
        {isError ? <ErrorState message="Could not load faults." onRetry={refetch} />
          : isLoading ? <p className="p-8 text-center text-sm text-slate-500">Loading…</p>
            : !data?.results.length ? <EmptyState icon={<AlertTriangle className="w-7 h-7" />} title="No faults match" description="Try another status or time range." />
              : (
                <>
                  <div className={cn('tbl-head', cols)}><span>Risk</span><span>Machine & problem</span><span>Status</span><span>{isIncharge ? 'Reported' : 'Reported by'}</span>{isAdmin && <span>Assigned to</span>}<span className="text-right">Actions</span></div>
                  <div>
                    {data.results.map((f) => {
                      const ageDays = Math.floor((dataUpdatedAt - new Date(f.reported_at).getTime()) / 864e5);
                      const open = ['unaddressed', 'in-progress', 'scheduled'].includes(f.status);
                      const unassigned = isAdmin && !f.assigned_to?.length;
                      return (
                        <div key={f.fault_id} id={`row-${f.fault_id}`}
                          className={cn('tbl-row', cols,
                            unassigned && 'bg-red-50/70 hover:bg-red-50 dark:bg-red-950/30 dark:hover:bg-red-950/40 shadow-[inset_3px_0_0_theme(colors.red.500)]',
                            highlight === f.fault_id && 'bg-amber-50 dark:bg-amber-900/20 animate-highlight-pulse')}>
                          <RiskBadge risk={f.risk_factor} />
                          <div className="min-w-0 flex-1 basis-60 md:basis-auto">
                            <p className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                              <MachineLink itemId={f.system_item_id}>{f.system_host_name}</MachineLink>
                              <span className="font-normal text-slate-500"> · {f.lab_name ?? 'No lab'} · {f.fault_type}</span>
                            </p>
                            <p className="text-xs text-slate-500 line-clamp-2">{f.description}</p>
                            {f.resolved && (
                              <p className="text-xs text-emerald-700 dark:text-emerald-400 mt-0.5 flex items-center gap-1">
                                <Wrench className="w-3 h-3" /> {f.resolved.resolved_by_username}: {f.resolved.resolution_summary || 'resolved'}
                              </p>
                            )}
                            {f.feedback && (
                              <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5 min-w-0">
                                <Stars value={f.feedback.rating} size="w-3 h-3" />
                                {f.feedback.is_complaint && (
                                  <span className="inline-flex items-center gap-0.5 text-red-600 dark:text-red-400 font-medium"><Flag className="w-3 h-3" />Complaint</span>
                                )}
                                {f.feedback.comment && <span className="truncate">“{f.feedback.comment}”</span>}
                              </p>
                            )}
                          </div>
                          <span><StatusBadge status={f.status} /></span>
                          <div className="text-xs text-slate-500 min-w-0">
                            {!isIncharge && <p className="truncate">by {f.reported_by_username}</p>}
                            <p className={cn(open && ageDays >= 7 && 'text-amber-700 dark:text-amber-400')}>{timeAgo(f.reported_at)}</p>
                          </div>
                          {isAdmin && (
                            <div className="text-xs min-w-0">
                              {f.assigned_to?.length ? (
                                <p className="truncate text-slate-700 dark:text-slate-300" title={f.assigned_to.join(', ')}>
                                  <span className="md:hidden text-slate-500">Assigned to </span>{f.assigned_to.join(', ')}
                                </p>
                              ) : (
                                <p className="inline-flex items-center gap-1 font-medium text-red-700 dark:text-red-400" title="This lab has no assistant">
                                  <UserX className="w-3.5 h-3.5" aria-hidden /> <span aria-label="No assistant">–</span>
                                </p>
                              )}
                            </div>
                          )}
                          <div className="flex items-center justify-end gap-1 ml-auto md:ml-0">
                            {canHandleFaults && (
                              <button className="btn-secondary !py-1 !px-2 text-xs"
                                onClick={() => setStatusTarget({ id: f.fault_id, host: f.system_host_name, status: f.status, risk: f.risk_factor })}>Update</button>
                            )}
                            {isIncharge && f.status === 'resolved' && f.resolved && (
                              <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setRateTarget(f)}>
                                {f.feedback ? 'Change rating' : 'Rate fix'}
                              </button>
                            )}
                            {isIncharge && f.status !== 'resolved' && (
                              <button className="btn-ghost !p-1.5" title="Edit" aria-label="Edit" onClick={() => setEditTarget(f)}><Pencil className="w-3.5 h-3.5" /></button>
                            )}
                            {(isIncharge || isAdmin) && (
                              <button className="btn-ghost !p-1.5 text-red-500" title="Delete" aria-label="Delete" onClick={() => setDeleteTarget(f)}><Trash2 className="w-3.5 h-3.5" /></button>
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

      <ReportFaultModal open={reportOpen} onClose={() => setReportOpen(false)} showRisk={isAssistant} />
      <FaultStatusModal fault={statusTarget} onClose={() => setStatusTarget(null)} />
      {editTarget && <EditOwnFault fault={editTarget} onClose={() => setEditTarget(null)} />}
      {rateTarget && <RateFix fault={rateTarget} onClose={() => setRateTarget(null)} />}
      {deleteTarget && (
        <Modal open onClose={() => setDeleteTarget(null)} title="Delete fault report?" size="sm">
          <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">The report for <strong>{deleteTarget.system_host_name}</strong> will be removed permanently.</p>
          <div className="flex gap-2">
            <button className="btn-secondary flex-1" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn-danger flex-1" disabled={remove.isPending} onClick={() => remove.mutate(deleteTarget.fault_id)}>Delete</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
