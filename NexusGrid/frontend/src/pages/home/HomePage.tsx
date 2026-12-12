import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock, Package, PlusCircle, RefreshCw, ShieldOff, UserCog } from 'lucide-react';
import { homeApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { useAuthStore } from '@/store/authStore';
import { cn, timeAgo } from '@/lib/utils';
import ErrorState from '@/components/common/ErrorState';
import StatusBadge from '@/components/common/StatusBadge';
import { Age, Empty, MachineLink, ReasonChip, RiskBadge, Section, Stat } from '@/components/work/bits';
import {
  FaultStatusModal, RaiseRequestModal, ReportFaultModal, RequestStatusModal,
  type FaultLike, type RequestLike,
} from '@/components/work/WorkModals';
import type { AdminHome, AssistantHome, HomePayload, InchargeHome, LabHealth } from '@/types';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

// ─── No Roles ─────────────────────────────────────────────────────────────────

function WaitingForAccess() {
  const { user, refresh } = useAuthStore();
  const [checking, setChecking] = useState(false);
  // An admin may grant access while this screen is open; pick it up without a re-login.
  useEffect(() => {
    const t = window.setInterval(() => { void refresh(); }, 60_000);
    return () => window.clearInterval(t);
  }, [refresh]);
  return (
    <div className="flex items-center justify-center min-h-[60vh] animate-fade-in">
      <div className="card p-8 max-w-md text-center space-y-4">
        <div className="w-14 h-14 mx-auto bg-amber-100 dark:bg-amber-900/40 rounded-full flex items-center justify-center">
          <ShieldOff className="w-7 h-7 text-amber-600 dark:text-amber-400" />
        </div>
        <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">Waiting for access</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          Your account <strong>{user?.username}</strong> exists but has no role yet. An administrator
          needs to give you a role and assign your labs. This page updates on its own when they do.
        </p>
        <div className="flex gap-2 justify-center">
          <button
            className="btn-primary"
            disabled={checking}
            onClick={async () => { setChecking(true); await refresh(); setChecking(false); }}
          >
            <RefreshCw className={cn('w-4 h-4', checking && 'animate-spin')} /> Check again
          </button>
          <Link to="/app/profile" className="btn-secondary">Your profile</Link>
        </div>
      </div>
    </div>
  );
}

function NoLabsNotice() {
  return (
    <div className="card p-6 text-center text-sm text-slate-600 dark:text-slate-400">
      You have no labs assigned right now, so there is nothing to show. Ask an administrator to assign your labs.
    </div>
  );
}

// ─── Shared lab health ────────────────────────────────────────────────────────

function LabHealthCard({ lab, staleAfter }: { lab: LabHealth; staleAfter: number }) {
  return (
    <div className={cn('card p-4 space-y-3', lab.attention.length && 'ring-1 ring-amber-300 dark:ring-amber-800')}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={lab.room_id ? `/app/layout/${lab.room_id}` : '/app/layout'} className="font-semibold text-slate-900 dark:text-slate-100 hover:text-brand-600">
            {lab.name}
          </Link>
          {lab.location && <p className="text-xs text-slate-500 truncate">{lab.location}</p>}
        </div>
        {!lab.has_assistant && <ReasonChip reason="no_assistant" />}
      </div>
      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2">
          <dt className="text-[11px] text-slate-500">Machines down</dt>
          <dd className={cn('text-lg font-bold tabular-nums', lab.offline + lab.non_functional ? 'text-red-600 dark:text-red-400' : 'text-slate-800 dark:text-slate-100')}>
            {lab.offline + lab.non_functional}<span className="text-xs font-normal text-slate-400">/{lab.systems}</span>
          </dd>
        </div>
        <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2">
          <dt className="text-[11px] text-slate-500">Open faults</dt>
          <dd className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{lab.open_faults}</dd>
        </div>
        <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2">
          <dt className="text-[11px] text-slate-500">Pending requests</dt>
          <dd className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{lab.pending_requests}</dd>
        </div>
      </dl>
      {(lab.critical_faults > 0 || lab.stale_faults > 0 || lab.stale_requests > 0) && (
        <p className="text-xs text-red-600 dark:text-red-400">
          {[
            lab.critical_faults && `${lab.critical_faults} critical`,
            lab.stale_faults && `${lab.stale_faults} fault(s) open > ${staleAfter} days`,
            lab.stale_requests && `${lab.stale_requests} request(s) waiting > ${staleAfter} days`,
          ].filter(Boolean).join(' · ')}
        </p>
      )}
    </div>
  );
}

// ─── Administrator ───────────────────────────────────────────────────────────

function AdminView({ data }: { data: AdminHome }) {
  const { totals, unassigned_work: unassigned, waiting_accounts: waiting, spending } = data;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Labs needing attention" value={totals.labs_needing_attention} sub={`of ${totals.labs} labs`}
          tone={totals.labs_needing_attention ? 'warn' : 'good'} />
        <Stat label="Work nobody can progress" value={unassigned.faults + unassigned.requests}
          sub={`${unassigned.faults} faults · ${unassigned.requests} requests · ${unassigned.labs_without_assistant} labs without an assistant`}
          tone={unassigned.faults + unassigned.requests ? 'bad' : 'good'} to="/app/people" />
        <Stat label="Waiting for access" value={waiting.count} sub="accounts with no role" tone={waiting.count ? 'warn' : 'default'}
          to="/app/people?role=No%20Roles" />
        <Stat label="Spent this month" value={rupees(spending.this_month)}
          sub={`${rupees(spending.last_month)} last month · ${spending.pending_requests} requests to decide`} to="/app/requests?status=Pending" />
      </div>

      <Section title="Labs needing attention" count={data.labs_needing_attention.length}>
        {data.labs_needing_attention.length === 0 ? <Empty>Every lab is staffed and up to date.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>{['Lab', 'Why', 'Open faults', 'Requests', 'Down', ''].map((h) => <th key={h} className="px-4 py-2 table-header">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50">
                {data.labs_needing_attention.map((lab) => (
                  <tr key={lab.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-800 dark:text-slate-200">{lab.name}</td>
                    <td className="px-4 py-2.5"><div className="flex flex-wrap gap-1">{lab.attention.map((r) => <ReasonChip key={r} reason={r} />)}</div></td>
                    <td className="px-4 py-2.5 tabular-nums">{lab.open_faults}{lab.stale_faults > 0 && <span className="text-red-600 dark:text-red-400"> ({lab.stale_faults} stale)</span>}</td>
                    <td className="px-4 py-2.5 tabular-nums">{lab.pending_requests}</td>
                    <td className="px-4 py-2.5 tabular-nums">{lab.offline + lab.non_functional}/{lab.systems}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {(!lab.has_assistant || !lab.has_incharge) && (
                        <Link to={`/app/people?lab=${lab.id}`} className="btn-secondary !py-1 !px-2 text-xs mr-1"><UserCog className="w-3.5 h-3.5" /> Staff</Link>
                      )}
                      <Link to={lab.room_id ? `/app/layout/${lab.room_id}` : '/app/layout'} className="btn-ghost !py-1 !px-2 text-xs">Open</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Section title={`Faults open more than ${data.stale_after_days} days`} count={data.stale_faults.length}
          action={<Link to="/app/faults?status=open&sort=oldest" className="text-xs text-brand-600">All open faults</Link>}>
          {data.stale_faults.length === 0 ? <Empty>No stale faults.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {data.stale_faults.map((f) => (
                <li key={f.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <RiskBadge risk={f.risk} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate"><MachineLink itemId={f.item_id}>{f.host}</MachineLink> <span className="text-slate-500">· {f.lab ?? 'No lab'}</span></p>
                    <p className="text-xs text-slate-500 truncate">{f.summary}</p>
                  </div>
                  <StatusBadge status={f.status} />
                  <Age days={f.age_days} staleAfter={data.stale_after_days} />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title={`Requests waiting more than ${data.stale_after_days} days`} count={data.stale_requests.length}
          action={<Link to="/app/requests?status=Pending&sort=oldest" className="text-xs text-brand-600">All pending</Link>}>
          {data.stale_requests.length === 0 ? <Empty>No stale requests.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {data.stale_requests.map((r) => (
                <li key={r.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{r.name} ×{r.quantity}</p>
                    <p className="text-xs text-slate-500 truncate"><MachineLink itemId={r.item_id}>{r.host}</MachineLink> · {r.lab ?? 'No lab'} · {r.requested_by}</p>
                  </div>
                  <Link to={`/app/requests?highlight=${r.id}`} className="btn-secondary !py-1 !px-2 text-xs">Decide</Link>
                  <Age days={r.age_days} staleAfter={data.stale_after_days} />
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {waiting.recent.length > 0 && (
        <Section title="Waiting for access" count={waiting.count} action={<Link to="/app/people?role=No%20Roles" className="text-xs text-brand-600">Manage</Link>}>
          <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
            {waiting.recent.map((u) => (
              <li key={u.id} className="px-4 py-2.5 flex items-center justify-between text-sm">
                <span className="font-medium">{u.username}</span>
                <span className="text-xs text-slate-500">created {timeAgo(u.date_joined)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

// ─── Lab Assistant ───────────────────────────────────────────────────────────

function AssistantView({ data }: { data: AssistantHome }) {
  const [faultTarget, setFaultTarget] = useState<FaultLike | null>(null);
  const [requestTarget, setRequestTarget] = useState<RequestLike | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [raiseOpen, setRaiseOpen] = useState(false);
  if (data.labs.length === 0) return <NoLabsNotice />;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <button className="btn-danger" onClick={() => setReportOpen(true)}><AlertTriangle className="w-4 h-4" /> Report fault</button>
        <button className="btn-secondary" onClick={() => setRaiseOpen(true)}><PlusCircle className="w-4 h-4" /> Request resource</button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Section title="Open faults, most urgent first" count={data.faults.count} className="xl:col-span-2"
          action={<Link to="/app/faults?status=open&sort=risk" className="text-xs text-brand-600">All</Link>}>
          {data.faults.items.length === 0 ? <Empty>No open faults in your labs.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {data.faults.items.map((f) => (
                <li key={f.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <RiskBadge risk={f.risk} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium"><MachineLink itemId={f.item_id}>{f.host}</MachineLink>
                      <span className="font-normal text-slate-500"> · {f.lab} · {f.type}</span></p>
                    <p className="text-xs text-slate-500 truncate">{f.summary}</p>
                  </div>
                  <span className="hidden sm:inline"><StatusBadge status={f.status} /></span>
                  <Age days={f.age_days} staleAfter={data.stale_after_days} />
                  <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setFaultTarget({ id: f.id, host: f.host, status: f.status, risk: f.risk })}>Update</button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Offline machines" count={data.offline.count}
          action={<Link to="/app/machines" className="text-xs text-brand-600">Machines</Link>}>
          {data.offline.items.length === 0 ? <Empty>Every monitored machine is reporting.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50 max-h-[28rem] overflow-y-auto">
              {data.offline.items.map((m) => (
                <li key={m.system_id} className="px-4 py-2 flex items-center justify-between gap-2 text-sm">
                  <span className="truncate"><MachineLink itemId={m.item_id}>{m.host}</MachineLink> <span className="text-xs text-slate-500">{m.lab}</span></span>
                  <span className="text-xs text-slate-500 flex items-center gap-1 shrink-0"><Clock className="w-3 h-3" />{m.last_seen ? timeAgo(m.last_seen) : 'never'}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <Section title="Pending requests, oldest first" count={data.requests.count}
        action={<Link to="/app/requests?status=Pending" className="text-xs text-brand-600">All</Link>}>
        {data.requests.items.length === 0 ? <Empty>No pending requests.</Empty> : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
            {data.requests.items.map((r) => (
              <li key={r.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                <Package className="w-4 h-4 text-slate-400 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{r.name} ×{r.quantity}</p>
                  <p className="text-xs text-slate-500 truncate"><MachineLink itemId={r.item_id}>{r.host}</MachineLink> · {r.lab} · {r.requested_by}</p>
                </div>
                <Age days={r.age_days} staleAfter={data.stale_after_days} />
                <button className="btn-secondary !py-1 !px-2 text-xs"
                  onClick={() => setRequestTarget({ id: r.id, name: r.name, host: r.host, status: r.status, quantity: r.quantity })}>Decide</button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {data.labs.map((lab) => <LabHealthCard key={lab.id} lab={lab} staleAfter={data.stale_after_days} />)}
      </div>

      <FaultStatusModal fault={faultTarget} onClose={() => setFaultTarget(null)} />
      <RequestStatusModal request={requestTarget} onClose={() => setRequestTarget(null)} />
      <ReportFaultModal open={reportOpen} onClose={() => setReportOpen(false)} showRisk />
      <RaiseRequestModal open={raiseOpen} onClose={() => setRaiseOpen(false)} />
    </div>
  );
}

// ─── Lab Incharge ────────────────────────────────────────────────────────────

function InchargeView({ data }: { data: InchargeHome }) {
  const [reportOpen, setReportOpen] = useState(false);
  const [raiseOpen, setRaiseOpen] = useState(false);
  if (data.labs.length === 0) return <NoLabsNotice />;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <button className="btn-danger" onClick={() => setReportOpen(true)}><AlertTriangle className="w-4 h-4" /> Report fault</button>
        <button className="btn-secondary" onClick={() => setRaiseOpen(true)}><PlusCircle className="w-4 h-4" /> Request resource</button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {data.labs.map((lab) => <LabHealthCard key={lab.id} lab={lab} staleAfter={data.stale_after_days} />)}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <Section title="Faults I reported" count={data.my_faults.length} action={<Link to="/app/faults" className="text-xs text-brand-600">All</Link>}>
          {data.my_faults.length === 0 ? <Empty>Nothing reported recently.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {data.my_faults.map((f) => (
                <li key={f.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate"><MachineLink itemId={f.item_id}>{f.host}</MachineLink> <span className="text-slate-500">· {f.lab}</span></p>
                    <p className="text-xs text-slate-500 truncate">{f.summary}</p>
                  </div>
                  <StatusBadge status={f.status} />
                  <span className="text-xs text-slate-500 w-20 text-right">{timeAgo(f.resolved_at ?? f.reported_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Requests I raised" count={data.my_requests.length} action={<Link to="/app/requests" className="text-xs text-brand-600">All</Link>}>
          {data.my_requests.length === 0 ? <Empty>Nothing requested recently.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {data.my_requests.map((r) => (
                <li key={r.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{r.name} ×{r.quantity}</p>
                    <p className="text-xs text-slate-500 truncate">{r.host} · {r.lab}</p>
                  </div>
                  <StatusBadge status={r.status} />
                  <span className="text-xs text-slate-500 w-20 text-right">{timeAgo(r.provided_at ?? r.requested_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      <ReportFaultModal open={reportOpen} onClose={() => setReportOpen(false)} showRisk={false} />
      <RaiseRequestModal open={raiseOpen} onClose={() => setRaiseOpen(false)} />
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function HomePage() {
  const { hasAccess, role } = useAbilities();
  const user = useAuthStore((s) => s.user);
  const { data, isLoading, isError, refetch, isFetching } = useQuery<HomePayload>({
    queryKey: ['home', role],
    queryFn: homeApi.get,
    enabled: hasAccess,
    refetchInterval: 60_000,
  });

  if (!hasAccess) return <WaitingForAccess />;
  if (isError) return <ErrorState message="Could not load your home page." onRetry={refetch} />;

  const subtitle = {
    Administrator: 'Decisions waiting across the estate.',
    'Lab Assistant': 'Your work queue in the labs you look after.',
    'Lab Incharge': 'Health of your labs and what you reported.',
    'No Roles': '',
  }[role];

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate">Hello, {user?.username}</h1>
          <p className="text-sm text-slate-500">{subtitle}</p>
        </div>
        <button onClick={() => refetch()} className="btn-ghost" aria-label="Refresh"><RefreshCw className={cn('w-4 h-4', isFetching && 'animate-spin')} /></button>
      </div>
      {isLoading || !data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 animate-pulse">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-24 card" />)}
        </div>
      ) : data.role === 'Administrator' ? <AdminView data={data} />
        : data.role === 'Lab Assistant' ? <AssistantView data={data} />
          : <InchargeView data={data} />}
    </div>
  );
}
