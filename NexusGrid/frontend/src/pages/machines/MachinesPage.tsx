import AgentDownloadButton from '@/components/work/AgentDownloadButton';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Activity, Monitor, Power, RefreshCw, Search } from 'lucide-react';
import { Meter } from '@/components/common/viz';
import { monitoringApi } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import PageHeader from '@/components/common/PageHeader';
import ErrorState from '@/components/common/ErrorState';
import EmptyState from '@/components/common/EmptyState';
import { TabLinks } from '@/components/work/bits';
import { ActionLog, RunActionModal } from '@/components/work/RemoteActions';
import { useAbilities } from '@/lib/access';
import type { MachineRow } from '@/types';

const HIGH = 85;

const STATE_DOT: Record<string, string> = { online: 'bg-emerald-500', offline: 'bg-red-500', unknown: 'bg-slate-400' };

/** Machines that report telemetry, offline first, so the next thing to walk over to is at the top. */
export default function MachinesPage() {
  const { isAdmin } = useAbilities();
  const [search, setSearch] = useState('');
  const [state, setState] = useState<'all' | 'offline' | 'high'>('all');
  const [lab, setLab] = useState('');
  const [params] = useSearchParams();
  const tab = params.get('tab') === 'actions' ? 'actions' : 'machines';
  const [selected, setSelected] = useState<number[]>([]);     // system ids
  const [acting, setActing] = useState(false);
  const { data, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useQuery<{ machines: MachineRow[]; can_run_actions: boolean }>({
    queryKey: ['machines'],
    queryFn: monitoringApi.machines,
    refetchInterval: 30_000,
  });
  const machines = useMemo(() => data?.machines ?? [], [data]);
  const labs = useMemo(() => [...new Set(machines.map((m) => m.lab_name ?? 'Not placed'))].sort(), [machines]);
  const offline = machines.filter((m) => m.state !== 'online').length;
  const high = (m: MachineRow) => [m.cpu, m.ram, m.disk].some((v) => (v ?? 0) > HIGH);
  const shown = machines.filter((m) => {
    if (state === 'offline' && m.state === 'online') return false;
    if (state === 'high' && !high(m)) return false;
    if (lab && (m.lab_name ?? 'Not placed') !== lab) return false;
    const q = search.trim().toLowerCase();
    return !q || m.hostname.toLowerCase().includes(q) || (m.ip_address ?? '').includes(q);
  });
  const canAct = !!data?.can_run_actions;
  const usable = shown.filter((m) => m.accepts_actions && m.system_id != null);
  // Only what is on screen and can still take an action counts as selected.
  const chosen = usable.filter((m) => selected.includes(m.system_id!));
  const allChosen = usable.length > 0 && chosen.length === usable.length;

  return (
    <div className="space-y-4 animate-fade-in">
      <PageHeader
        icon={Activity} tone="emerald"
        title="Machines"
        description={isAdmin ? 'Every machine running the monitoring agent.' : 'Machines in your labs running the monitoring agent.'}
        actions={<div className="flex items-center gap-2"><AgentDownloadButton className="!py-1.5" /><button className="btn-ghost" onClick={() => refetch()} aria-label="Refresh"><RefreshCw className={cn('w-4 h-4', isFetching && 'animate-spin')} /></button></div>}
      />
      <TabLinks tabs={[{ id: 'machines', label: 'Machines' }, { id: 'actions', label: 'Action log' }]} active={tab} />
      {tab === 'actions' ? <div className="card overflow-hidden"><ActionLog /></div> : <>
      <div className="card p-3 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-44">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input className="input pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Host name or IP" aria-label="Search machines" />
        </div>
        <div className="flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-sm" role="group" aria-label="Filter">
          {([['all', `All ${machines.length}`], ['offline', `Not reporting ${offline}`], ['high', 'Over 85%']] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setState(k)} aria-pressed={state === k}
              className={cn('px-3 py-1.5', state === k ? 'bg-brand-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300')}>{label}</button>
          ))}
        </div>
        {labs.length > 1 && (
          <select className="input !w-auto" value={lab} onChange={(e) => setLab(e.target.value)} aria-label="Lab">
            <option value="">All labs</option>
            {labs.map((l) => <option key={l}>{l}</option>)}
          </select>
        )}
      </div>

      {canAct && !!machines.length && (
        <div className="card p-3 flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={allChosen} disabled={!usable.length} onChange={() => setSelected(allChosen ? [] : usable.map((m) => m.system_id!))} />
            Select all shown ({usable.length})
          </label>
          <button className="btn-primary !py-1.5" disabled={!chosen.length} onClick={() => setActing(true)}><Power className="w-4 h-4" /> Action{chosen.length ? ` on ${chosen.length}` : ''}</button>
          <span className="text-xs text-slate-500">Choose a lab above to act on a whole lab. Only computers that are online with the current agent can be selected.</span>
        </div>
      )}
      <div className="card overflow-hidden">
        {isError ? <ErrorState message="Could not load machines." onRetry={refetch} />
          : isLoading ? <p className="p-8 text-center text-sm text-slate-500">Loading…</p>
            : !machines.length ? <EmptyState icon={<Activity className="w-7 h-7" />} title="No machines are reporting" description="Install the monitoring agent on lab computers." />
              : !shown.length ? <EmptyState icon={<Search className="w-7 h-7" />} title="Nothing matches" />
                : (
                  <div>
                    <div className="tbl-head md:grid-cols-[minmax(0,1fr)_minmax(280px,420px)_230px]"><span>Machine</span><span>Usage</span><span className="text-right">Status</span></div>
                    {shown.map((m) => {
                      const row = (
                        <div className="tbl-row md:grid-cols-[minmax(0,1fr)_minmax(280px,420px)_230px]">
                          <div className="flex items-center gap-3 min-w-0 flex-1 basis-56 md:basis-auto">
                            <span className={cn('relative w-9 h-9 rounded-xl flex items-center justify-center shrink-0', 'bg-slate-100 dark:bg-slate-800 text-slate-500')}>
                              <Monitor className="w-4.5 h-4.5" />
                              <span className={cn('absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-slate-900', STATE_DOT[m.state] ?? STATE_DOT.unknown)} />
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{m.hostname}</p>
                              <p className="text-xs text-slate-500 truncate">{m.lab_name ?? 'Not placed in a lab'}{m.ip_address ? ` · ${m.ip_address}` : ''}{m.agent_state === 'waiting' && ' · agent update waiting'}{m.agent_state === 'failed' && <span className="text-red-600 dark:text-red-400"> · agent update failed</span>}</p>
                            </div>
                          </div>
                          {m.state === 'online' ? (
                            <div className="grid grid-cols-3 gap-3 w-full md:w-auto">
                              <Meter label="CPU" value={m.cpu} /><Meter label="RAM" value={m.ram} /><Meter label="Disk" value={m.disk} />
                            </div>
                          ) : (
                            <p className="text-xs text-slate-500">Last seen <span className="font-semibold text-red-600 dark:text-red-400">{m.last_seen ? timeAgo(m.last_seen) : 'never'}</span></p>
                          )}
                          <div className="flex md:justify-end gap-1.5">
                            {m.system_status === 'non-functional' && <span className="badge bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900">Non-functional</span>}
                            <span className={cn('badge', m.state === 'online' ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900' : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700')}>
                              {m.state === 'online' ? 'Online' : 'Not reporting'}
                            </span>
                          </div>
                        </div>
                      );
                      return (
                        <div key={m.hostname} className="flex items-center">
                          {canAct && (
                            <input type="checkbox" className="ml-4 shrink-0" aria-label={`Select ${m.hostname}`} disabled={!m.accepts_actions || m.system_id == null}
                              checked={chosen.includes(m)} onChange={(e) => setSelected((ids) => (e.target.checked ? [...ids, m.system_id!] : ids.filter((x) => x !== m.system_id)))} />
                          )}
                          <div className="flex-1 min-w-0">{m.item_id ? <Link to={`/app/system/${m.item_id}`} className="block">{row}</Link> : row}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
      </div>
      {dataUpdatedAt > 0 && <p className="text-xs text-slate-400 text-center">Updated {timeAgo(new Date(dataUpdatedAt).toISOString())} · refreshes every 30 seconds</p>}
      </>}
      {acting && <RunActionModal targets={chosen.map((m) => ({ id: m.system_id!, name: m.hostname }))} onClose={() => setActing(false)} onDone={() => setSelected([])} />}
    </div>
  );
}
