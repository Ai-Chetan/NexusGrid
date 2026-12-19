/**
 * Equipment staff want for official use. Staff follow their own requests;
 * administrators see all of them, export one list for the management and
 * record the outcome for one or many at a time.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FileDown, Laptop, MessageSquare, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, equipmentApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn, formatRupees, timeAgo } from '@/lib/utils';
import EmptyState from '@/components/common/EmptyState';
import ErrorState from '@/components/common/ErrorState';
import Modal from '@/components/common/Modal';
import StatusBadge from '@/components/common/StatusBadge';
import { Pager, SearchBox, useHighlight, useListParams } from '@/components/work/ListControls';
import type { EquipmentRequest } from '@/types';
import { EquipmentFormModal, EquipmentStatusModal } from './EquipmentModals';
import {
  EQUIPMENT_STATUSES, commonNext, exportEquipmentCsv, exportEquipmentPdf, fetchAllEquipment, statusLabel, type EquipmentPage,
} from './equipment';

const COLS_ADMIN = 'md:grid-cols-[20px_minmax(0,1fr)_170px_160px_118px]';
const COLS_STAFF = 'md:grid-cols-[minmax(0,1fr)_170px_130px_84px]';

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return <p className="text-xs text-slate-500 break-words"><span className="text-slate-700 dark:text-slate-300">{label}:</span> {children}</p>;
}

export default function EquipmentList() {
  const { isAdmin } = useAbilities();
  const qc = useQueryClient();
  const { get, set, highlight: linkTo } = useListParams({ status: 'all', sort: 'newest', search: '', page: '1' });
  // Kept across pages and filters, so a list for the management can be put together step by step.
  const [selected, setSelected] = useState<Map<number, EquipmentRequest>>(new Map());
  const [statusRows, setStatusRows] = useState<EquipmentRequest[] | null>(null);
  const [editTarget, setEditTarget] = useState<EquipmentRequest | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EquipmentRequest | null>(null);
  const page = Number(get('page')) || 1;
  const filters = { status: get('status'), sort: get('sort'), search: get('search') };

  const { data, isLoading, isError, refetch } = useQuery<EquipmentPage>({
    queryKey: ['equipment', filters, page, linkTo],
    queryFn: ({ signal }) => equipmentApi.list({ ...filters, page, page_size: 20, highlight: linkTo }, signal).then((r) => r.data),
    placeholderData: (prev) => prev,
  });
  const rows = data?.results ?? [];
  const highlight = useHighlight(data?.results.map((r) => r.id), 'highlight', data?.page);
  const cols = isAdmin ? COLS_ADMIN : COLS_STAFF;
  const picked = [...selected.values()];
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));

  const toggle = (items: EquipmentRequest[], on: boolean) => setSelected((prev) => {
    const next = new Map(prev);
    for (const r of items) { if (on) next.set(r.id, r); else next.delete(r.id); }
    return next;
  });

  const remove = useMutation({
    mutationFn: (r: EquipmentRequest) => equipmentApi.delete(r.id),
    onSuccess: (_res, r) => {
      for (const key of ['equipment', 'home']) qc.invalidateQueries({ queryKey: [key] });
      toggle([r], false); toast.success('Request deleted'); setDeleteTarget(null);
    },
    onError: (e) => toast.error(apiError(e, 'Could not delete')),
  });

  const exporter = useMutation({
    mutationFn: async (format: 'pdf' | 'csv') => {
      const list = picked.length ? picked : await fetchAllEquipment(filters);
      if (format === 'pdf') await exportEquipmentPdf(list); else exportEquipmentCsv(list);
    },
    onError: (e) => toast.error(apiError(e, 'Could not export the list')),
  });

  const chips = [
    { value: 'all', label: 'All', count: data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : undefined },
    ...EQUIPMENT_STATUSES.map((s) => ({ ...s, count: data?.counts[s.value] })),
  ];
  const canMove = commonNext(picked).length > 0;

  return (
    <div className="space-y-4">
      <div className="card p-3 space-y-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Status">
          {chips.map((c) => (
            <button key={c.value} aria-pressed={get('status') === c.value} onClick={() => set({ status: c.value })}
              className={cn('inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition-colors', get('status') === c.value
                ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                : 'border-slate-200 text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:text-slate-300 dark:hover:border-slate-600')}>
              {c.label} <span className="tabular-nums opacity-70">{c.count ?? '–'}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <SearchBox value={get('search')} onChange={(v) => set({ search: v })} placeholder={isAdmin ? 'Search person, item, reason, brand' : 'Search item, reason, brand'} />
          <select className="input !w-auto" value={get('sort')} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
          </select>
          {isAdmin && (
            <>
              <button className="btn-secondary" disabled={!data?.count && !picked.length || exporter.isPending} onClick={() => exporter.mutate('pdf')}><FileDown className="w-4 h-4" /> PDF</button>
              <button className="btn-secondary" disabled={!data?.count && !picked.length || exporter.isPending} onClick={() => exporter.mutate('csv')} title="Opens in Excel"><FileDown className="w-4 h-4" /> CSV</button>
            </>
          )}
        </div>
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 min-h-8">
            {picked.length ? (
              <>
                <span className="font-medium text-slate-800 dark:text-slate-100">{picked.length} selected</span>
                <button className="btn-primary !py-1 !px-2.5 text-xs" disabled={!canMove} onClick={() => setStatusRows(picked)}>Update status</button>
                <button className="btn-ghost !py-1 !px-2.5 text-xs" onClick={() => setSelected(new Map())}>Clear</button>
                <span>{canMove ? 'PDF and CSV contain the selected requests.' : 'These are at different stages, so they cannot be moved together.'}</span>
              </>
            ) : <span>PDF and CSV contain every request shown by the current filter. Select requests to export or update only those.</span>}
          </div>
        )}
      </div>

      <div className="card overflow-hidden">
        {isError ? <ErrorState message="Could not load requests." onRetry={refetch} />
          : isLoading ? <p className="p-8 text-center text-sm text-slate-500">Loading…</p>
            : !rows.length ? (
              <EmptyState icon={<Laptop className="w-7 h-7" />} title="No equipment requests"
                description={get('status') !== 'all' || get('search') ? 'Try another status or search.' : isAdmin ? 'Requests from lab staff appear here.' : 'Need a laptop, desktop or component for your work? Send a request.'} />
            ) : (
              <>
                <div className={cn('tbl-head', cols)}>
                  {isAdmin && <input type="checkbox" checked={allOnPage} onChange={(e) => toggle(rows, e.target.checked)} aria-label="Select all on this page" />}
                  <span>Item</span><span>Status</span><span>{isAdmin ? 'Requested by' : 'Requested'}</span><span className="text-right">Actions</span>
                </div>
                <div>
                  {rows.map((r) => (
                    <div key={r.id} id={`row-${r.id}`}
                      className={cn('tbl-row', cols, highlight === r.id && 'bg-amber-50 dark:bg-amber-900/20 animate-highlight-pulse')}>
                      {isAdmin && <input type="checkbox" checked={selected.has(r.id)} onChange={(e) => toggle([r], e.target.checked)} aria-label={`Select ${r.title} for ${r.requested_by_username}`} />}
                      <div className="min-w-0 flex-1 basis-60 md:basis-auto space-y-0.5">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                          {r.title} ×{r.quantity}{r.item_name && <span className="font-normal text-slate-500"> · {r.category}</span>}
                        </p>
                        <Detail label="Why">{r.reason}</Detail>
                        <Detail label="Job">{r.job_domain}{r.job_details && `. ${r.job_details}`}</Detail>
                        {(r.configuration || r.brand) && <Detail label="Wants">{[r.configuration, r.brand].filter(Boolean).join(' · ')}</Detail>}
                        <Detail label={r.status === 'Issued' ? 'Cost' : 'Approx. cost'}>
                          {formatRupees(r.line_total)}{r.quantity > 1 && ` (${formatRupees(Number(r.cost))} each)`}
                        </Detail>
                        {r.reference_url && (
                          <a href={r.reference_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-brand-600 dark:text-brand-400 hover:underline">
                            <ExternalLink className="w-3 h-3" /> Product link
                          </a>
                        )}
                        {r.admin_note && (
                          <p className="text-xs text-slate-700 dark:text-slate-300 flex items-start gap-1">
                            <MessageSquare className="w-3 h-3 mt-0.5 shrink-0" /> <span className="min-w-0 break-words">{r.updated_by_username ?? 'Administrator'}: {r.admin_note}</span>
                          </p>
                        )}
                      </div>
                      <div className="space-y-0.5">
                        <StatusBadge status={r.status} text={statusLabel(r.status)} />
                        {r.status_changed_at && <p className="text-xs text-slate-500">{timeAgo(r.status_changed_at)}</p>}
                      </div>
                      <div className="text-xs text-slate-500 min-w-0">
                        {isAdmin && <p className="truncate text-slate-700 dark:text-slate-300">{r.requested_by_username}</p>}
                        {isAdmin && <p className="truncate" title={r.labs.join(', ')}>{r.requested_by_role}{r.labs.length > 0 && ` · ${r.labs.join(', ')}`}</p>}
                        <p>{timeAgo(r.requested_at)}</p>
                      </div>
                      <div className="flex items-center justify-end gap-1 ml-auto md:ml-0">
                        {isAdmin && <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setStatusRows([r])}>Update</button>}
                        {!isAdmin && r.status === 'Pending' && (
                          <button className="btn-ghost !p-1.5" title="Edit" aria-label="Edit" onClick={() => setEditTarget(r)}><Pencil className="w-3.5 h-3.5" /></button>
                        )}
                        {(isAdmin || r.status === 'Pending') && (
                          <button className="btn-ghost !p-1.5 text-red-500" title="Delete" aria-label="Delete" onClick={() => setDeleteTarget(r)}><Trash2 className="w-3.5 h-3.5" /></button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <Pager page={data!.page} totalPages={data!.total_pages} count={data!.count} onPage={(p) => set({ page: String(p) })} />
              </>
            )}
      </div>

      {statusRows && (
        <EquipmentStatusModal rows={statusRows} onClose={() => setStatusRows(null)}
          // Their status changed, so the copies held in the selection are out of date.
          onDone={() => toggle(statusRows, false)} />
      )}
      {editTarget && <EquipmentFormModal request={editTarget} onClose={() => setEditTarget(null)} />}
      {deleteTarget && (
        <Modal open onClose={() => setDeleteTarget(null)} title="Delete request?" size="sm">
          <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">The request for <strong>{deleteTarget.title}</strong> will be removed permanently.</p>
          <div className="flex gap-2">
            <button className="btn-secondary flex-1" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn-danger flex-1" disabled={remove.isPending} onClick={() => remove.mutate(deleteTarget)}>Delete</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
