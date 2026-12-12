import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Activity, RefreshCw, Search } from 'lucide-react';
import { monitoringApi } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import PageHeader from '@/components/common/PageHeader';
import ErrorState from '@/components/common/ErrorState';
import EmptyState from '@/components/common/EmptyState';
import { useAbilities } from '@/lib/access';
import type { MachineRow } from '@/types';

const HIGH = 85;

function Pill({ label, value }: { label: string; value: number | null }) {
  const tone = value == null ? 'text-slate-400 bg-slate-100 dark:bg-slate-800'
    : value > HIGH ? 'text-red-700 bg-red-100 dark:bg-red-900/40 dark:text-red-300'
      : value > 60 ? 'text-amber-700 bg-amber-100 dark:bg-amber-900/40 dark:text-amber-300'
        : 'text-emerald-700 bg-emerald-50 dark:bg-emerald-900/30 dark:text-emerald-300';
  return <span className={cn('inline-flex gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium tabular-nums', tone)}><span className="opacity-60">{label}</span>{value == null ? '—' : `${value.toFixed(0)}%`}</span>;
}

const STATE_DOT: Record<string, string> = { online: 'bg-emerald-500', offline: 'bg-red-500', unknown: 'bg-slate-400' };

/** Machines that report telemetry, offline first, so the next thing to walk over to is at the top. */
export default function MachinesPage() {
  const { isAdmin } = useAbilities();
  const [search, setSearch] = useState('');
  const [state, setState] = useState<'all' | 'offline' | 'high'>('all');
  const [lab, setLab] = useState('');
  const { data, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useQuery<{ machines: MachineRow[] }>({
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

  return (
    <div className="space-y-4 animate-fade-in">
      <PageHeader
        title="Machines"
        description={isAdmin ? 'Every machine running the monitoring agent.' : 'Machines in your labs running the monitoring agent.'}
        actions={<button className="btn-ghost" onClick={() => refetch()} aria-label="Refresh"><RefreshCw className={cn('w-4 h-4', isFetching && 'animate-spin')} /></button>}
      />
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

      <div className="card overflow-hidden">
        {isError ? <ErrorState message="Could not load machines." onRetry={refetch} />
          : isLoading ? <p className="p-8 text-center text-sm text-slate-500">Loading…</p>
            : !machines.length ? <EmptyState icon={<Activity className="w-7 h-7" />} title="No machines are reporting" description="Install the monitoring agent on lab computers." />
              : !shown.length ? <EmptyState icon={<Search className="w-7 h-7" />} title="Nothing matches" />
                : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
                    {shown.map((m) => {
                      const row = (
                        <div className="px-4 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span className={cn('w-2.5 h-2.5 rounded-full shrink-0', STATE_DOT[m.state] ?? STATE_DOT.unknown)} title={m.state} />
                          <div className="min-w-0 flex-1 basis-40">
                            <p className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">{m.hostname}</p>
                            <p className="text-xs text-slate-500 truncate">{m.lab_name ?? 'Not placed in a lab'}{m.ip_address ? ` · ${m.ip_address}` : ''}</p>
                          </div>
                          {m.state === 'online' ? (
                            <span className="flex gap-1"><Pill label="CPU" value={m.cpu} /><Pill label="RAM" value={m.ram} /><Pill label="Disk" value={m.disk} />{m.gpu != null && <Pill label="GPU" value={m.gpu} />}</span>
                          ) : (
                            <span className="text-xs text-red-600 dark:text-red-400">last seen {m.last_seen ? timeAgo(m.last_seen) : 'never'}</span>
                          )}
                          {m.system_status === 'non-functional' && <span className="badge bg-red-50 text-red-700 border-red-200">Non-functional</span>}
                        </div>
                      );
                      return <li key={m.hostname}>{m.item_id ? <Link to={`/app/system/${m.item_id}`} className="block hover:bg-slate-50 dark:hover:bg-slate-800/40">{row}</Link> : row}</li>;
                    })}
                  </ul>
                )}
      </div>
      {dataUpdatedAt > 0 && <p className="text-xs text-slate-400 text-center">Updated {timeAgo(new Date(dataUpdatedAt).toISOString())} · refreshes every 30 seconds</p>}
    </div>
  );
}
