/** Who used this machine, when, and which apps they ran (admins and the lab's assistants). */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { monitoringApi } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';
import { Pager, SearchBox } from '@/components/work/ListControls';
import { Empty, Section } from '@/components/work/bits';

function length(start: string, end: string | null) {
  const minutes = Math.max(0, Math.round(((end ? new Date(end) : new Date()).getTime() - new Date(start).getTime()) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export default function ActivitySection({ itemId, tracked, enrolled }: { itemId: number; tracked: boolean; enrolled: boolean }) {
  const [kind, setKind] = useState<'login' | 'app'>('login');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['machine-activity', itemId, kind, page, search],
    queryFn: () => monitoringApi.activity({ item_id: itemId, kind, page, search: search || undefined }),
    refetchInterval: 60_000,
  });
  const cols = kind === 'app' ? 'md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_150px_150px_80px]' : 'md:grid-cols-[minmax(0,1fr)_150px_150px_80px]';
  const off = !tracked ? 'Recording is switched off in Settings, so nothing new is being added.'
    : !enrolled ? 'This computer needs the current agent before anything is recorded.' : null;
  return (
    <Section title="Use of this computer" action={(
      <div className="flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-xs" role="group" aria-label="Show">
        {([['login', 'Sign-ins'], ['app', 'Apps']] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setPage(1); }}
            className={cn('px-3 py-1', kind === k ? 'bg-brand-600 text-white' : 'text-slate-600 dark:text-slate-300')}>{label}</button>
        ))}
      </div>
    )}>
      {off && <p className="px-5 py-2 text-xs text-amber-700 dark:text-amber-400 border-b border-slate-100 dark:border-slate-800">{off}</p>}
      {(search || (data?.count ?? 0) > 10) && (
        <div className="p-3 border-b border-slate-100 dark:border-slate-800">
          <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={kind === 'app' ? 'Search app or person' : 'Search person'} />
        </div>
      )}
      {isError ? <Empty>Could not load this.</Empty>
        : isLoading || !data ? <Empty>Loading…</Empty>
          : !data.results.length ? <Empty>Nothing recorded.</Empty> : (
            <>
              <div className={cn('tbl-head', cols)}>{kind === 'app' && <span>App</span>}<span>Person</span><span>{kind === 'app' ? 'Opened' : 'Signed in'}</span><span>{kind === 'app' ? 'Closed' : 'Signed out'}</span><span>Length</span></div>
              {data.results.map((r) => (
                <div key={r.id} className={cn('tbl-row text-sm', cols)}>
                  {kind === 'app' && <span className="font-medium truncate" title={r.app_name}>{r.app_name}</span>}
                  <span className="truncate" title={r.username}>{r.username}</span>
                  <span className="text-xs text-slate-500">{formatDateTime(r.started_at)}</span>
                  <span className="text-xs">{r.ended_at ? <span className="text-slate-500">{formatDateTime(r.ended_at)}</span> : <span className="text-emerald-600 dark:text-emerald-400 font-medium">Now</span>}</span>
                  <span className="text-xs text-slate-500 tabular-nums">{length(r.started_at, r.ended_at)}</span>
                </div>
              ))}
              <Pager page={data.page} totalPages={data.total_pages} count={data.count} onPage={setPage} />
            </>
          )}
      <p className="px-5 py-2 text-xs text-slate-500 border-t border-slate-100 dark:border-slate-800">Accurate to about a minute.</p>
    </Section>
  );
}
