import useSingleFlight from '@/hooks/useSingleFlight';
/** Run a remote action on one or many computers, and the log of past ones. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, remoteActionsApi } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';
import Modal from '@/components/common/Modal';
import StatusBadge from '@/components/common/StatusBadge';
import { Pager, SearchBox } from './ListControls';
import { Empty, MachineLink } from './bits';
import type { RemoteActionKind, RemoteActionRow } from '@/types';

const ACTIONS: { id: RemoteActionKind; label: string; effect: string; interrupts?: boolean }[] = [
  { id: 'message', label: 'Show a message', effect: 'Appears on screen for whoever is signed in.' },
  { id: 'lock', label: 'Lock the screen', effect: 'Back to the sign-in page at once. Open work is kept.' },
  { id: 'logoff', label: 'Log off', effect: 'Warns for 60 seconds, then logs everyone off. Unsaved work is lost.', interrupts: true },
  { id: 'restart', label: 'Restart', effect: 'Warns for 60 seconds, then restarts. Unsaved work is lost.', interrupts: true },
  { id: 'shutdown', label: 'Shut down', effect: 'Warns for 60 seconds, then shuts down. Someone must switch it on again.', interrupts: true },
  { id: 'clear_temp', label: 'Clear temporary files', effect: 'Deletes temporary files older than a day for whoever is signed in.' },
];

const STATUS_TEXT: Record<RemoteActionRow['status'], string> = {
  pending: 'Waiting', sent: 'Sent', done: 'Done', failed: 'Failed', expired: 'Not delivered', no_reply: 'No reply',
};

export function RunActionModal({ targets, onClose, onDone }: {
  targets: { id: number; name: string }[]; onClose: () => void; onDone?: () => void;
}) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<RemoteActionKind>('message');
  const [message, setMessage] = useState('');
  const action = ACTIONS.find((a) => a.id === kind)!;
  const takesNote = kind === 'message' || !!action.interrupts;
  const where = targets.length === 1 ? targets[0].name : `${targets.length} computers`;
  const once = useSingleFlight();
  const run = useMutation({
    mutationFn: () => remoteActionsApi.run({ action: kind, message: takesNote ? message.trim() : '', system_ids: targets.map((t) => t.id) }),
    onSuccess: (r) => {
      toast.success(`${action.label}: sent to ${r.queued} computer${r.queued === 1 ? '' : 's'}`);
      if (r.skipped.length) toast(`Skipped ${r.skipped.map((s) => `${s.hostname} (${s.reason})`).join(', ')}`, { duration: 8000 });
      qc.invalidateQueries({ queryKey: ['remote-actions'] });
      onDone?.();
      onClose();
    },
    onError: (e) => toast.error(apiError(e, 'Could not send the action')),
  });
  return (
    <Modal open onClose={onClose} title={`Action · ${where}`}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); once(() => run.mutateAsync()); }}>
        {targets.length > 1 && <p className="text-xs text-slate-500 max-h-16 overflow-y-auto">{targets.map((t) => t.name).join(', ')}</p>}
        <div>
          <label className="label" htmlFor="remote-action">What to do</label>
          <select id="remote-action" className="input" value={kind} onChange={(e) => setKind(e.target.value as RemoteActionKind)}>
            {ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
          <p className={cn('text-xs mt-1.5', action.interrupts ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500')}>{action.effect}</p>
        </div>
        {takesNote && (
          <div>
            <label className="label" htmlFor="remote-message">{kind === 'message' ? 'Message' : 'Add to the warning (optional)'}</label>
            <textarea id="remote-message" className="input min-h-20" maxLength={300} required={kind === 'message'} value={message} onChange={(e) => setMessage(e.target.value)} />
            <p className="text-xs text-slate-500 mt-1">Your username is shown with it.</p>
          </div>
        )}
        <p className="text-xs text-slate-500">Computers pick this up within about 15 seconds. If one does not within 5 minutes, it is not run there. Every action is logged.</p>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className={cn('flex-1', action.interrupts ? 'btn-danger' : 'btn-primary')} disabled={run.isPending || (kind === 'message' && !message.trim())}>
            {run.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            {action.interrupts ? `${action.label} ${where}` : 'Send'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ActionLog({ itemId }: { itemId?: number }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['remote-actions', itemId ?? 'all', page, search],
    queryFn: () => remoteActionsApi.list({ item_id: itemId, page, search: search || undefined }),
    refetchInterval: 10_000,
  });
  const cols = itemId ? 'md:grid-cols-[minmax(0,1fr)_130px_170px]' : 'md:grid-cols-[180px_minmax(0,1fr)_130px_170px]';
  return (
    <div>
      {!itemId && <div className="p-3 border-b border-slate-100 dark:border-slate-800"><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search computer or person" /></div>}
      {isError ? <Empty>Could not load the action log.</Empty>
        : isLoading || !data ? <Empty>Loading…</Empty>
          : !data.results.length ? <Empty>No actions yet.</Empty> : (
            <>
              <div className={cn('tbl-head', cols)}>{!itemId && <span>Computer</span>}<span>Action</span><span>Result</span><span>When</span></div>
              {data.results.map((r) => (
                <div key={r.id} className={cn('tbl-row text-sm', cols)}>
                  {!itemId && <span className="font-medium truncate"><MachineLink itemId={r.item_id}>{r.hostname}</MachineLink></span>}
                  <div className="min-w-0">
                    <p>{r.action_label} <span className="text-slate-500">· {r.requested_by_name}</span></p>
                    {(r.message || r.detail) && <p className="text-xs text-slate-500 break-words">{[r.message && `“${r.message}”`, r.detail].filter(Boolean).join(' · ')}</p>}
                  </div>
                  <span><StatusBadge status={r.status} text={STATUS_TEXT[r.status]} /></span>
                  <span className="text-xs text-slate-500">{formatDateTime(r.created_at)}</span>
                </div>
              ))}
              <Pager page={data.page} totalPages={data.total_pages} count={data.count} onPage={setPage} />
            </>
          )}
    </div>
  );
}
