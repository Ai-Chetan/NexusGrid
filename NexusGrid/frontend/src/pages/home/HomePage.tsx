import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, AlertTriangle, Building2, Clock, Hourglass, IndianRupee, ListChecks, Package, PlusCircle, RefreshCw,
  ShieldOff, UserCog, UserPlus, Users, WifiOff,
} from 'lucide-react';
import { homeApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { useAuthStore } from '@/store/authStore';
import { cn, timeAgo } from '@/lib/utils';
import ErrorState from '@/components/common/ErrorState';
import StatusBadge from '@/components/common/StatusBadge';
import { HEALTH_STYLE, HealthBar, Ring } from '@/components/common/viz';
import { Age, Empty, MachineLink, ReasonChip, RiskBadge, Section, Stat } from '@/components/work/bits';
import {
  FaultStatusModal, RaiseRequestModal, ReportFaultModal, RequestStatusModal,
  type FaultLike, type RequestLike,
} from '@/components/work/WorkModals';
import type { AdminHome, AssistantHome, HomePayload, InchargeHome, LabHealth } from '@/types';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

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
    <div className="flex items-center justify-center min-h-[70vh] animate-fade-in">
      <div className="card relative overflow-hidden p-10 max-w-lg text-center">
        <div aria-hidden className="absolute -top-24 left-1/2 -translate-x-1/2 w-80 h-80 rounded-full bg-amber-300/20 blur-3xl" />
        <div className="relative space-y-5">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 shadow-lg shadow-amber-500/30 flex items-center justify-center">
            <ShieldOff className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Waiting for access</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Your account <strong>{user?.username}</strong> exists but has no role yet. An administrator
            needs to give you a role and assign your labs. This page updates on its own when they do.
          </p>
          <div className="flex gap-2 justify-center">
            <button className="btn-primary" disabled={checking} onClick={async () => { setChecking(true); await refresh(); setChecking(false); }}>
              <RefreshCw className={cn('w-4 h-4', checking && 'animate-spin')} /> Check again
            </button>
            <Link to="/app/profile" className="btn-secondary">Your profile</Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function NoLabsNotice() {
  return (
    <div className="card p-10 text-center text-sm text-slate-600 dark:text-slate-400">
      You have no labs assigned right now, so there is nothing to show. Ask an administrator to assign your labs.
    </div>
  );
}

// ─── Shared lab health card ───────────────────────────────────────────────────

function healthOf(lab: LabHealth) {
  if (!lab.systems) return 'empty' as const;
  if (lab.critical_faults || lab.offline + lab.non_functional >= Math.max(1, Math.round(lab.systems * 0.25))) return 'bad' as const;
  if (lab.open_faults || lab.pending_requests || lab.offline) return 'warn' as const;
  return 'good' as const;
}

function LabHealthCard({ lab, staleAfter }: { lab: LabHealth; staleAfter: number }) {
  const h = HEALTH_STYLE[healthOf(lab)];
  const up = Math.max(lab.systems - lab.offline - lab.non_functional, 0);
  return (
    <Link to={lab.room_id ? `/app/layout/${lab.room_id}` : '/app/layout'}
      className="card relative overflow-hidden p-5 flex flex-col gap-4 hover:-translate-y-0.5 hover:shadow-lg transition-all">
      <span aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: h.fill }} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold text-slate-900 dark:text-white truncate">{lab.name}</p>
          <p className="text-xs text-slate-500 truncate">{lab.location || lab.code || 'Lab'}</p>
        </div>
        <Ring value={up} total={lab.systems} size={52} color={h.fill} label="Machines working" />
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          ['Down', lab.offline + lab.non_functional, lab.offline + lab.non_functional ? 'text-red-600 dark:text-red-400' : ''],
          ['Faults', lab.open_faults, lab.critical_faults ? 'text-red-600 dark:text-red-400' : ''],
          ['Requests', lab.pending_requests, ''],
        ].map(([label, n, tone]) => (
          <div key={label as string} className="rounded-xl bg-slate-50 dark:bg-slate-800/60 py-2">
            <p className={cn('text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100', tone as string)}>{n as number}</p>
            <p className="text-[10px] uppercase tracking-wider text-slate-500">{label as string}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5 min-h-[22px]">
        {!lab.has_assistant && <ReasonChip reason="no_assistant" />}
        {lab.critical_faults > 0 && <span className="badge bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900">{lab.critical_faults} critical</span>}
        {(lab.stale_faults + lab.stale_requests) > 0 && <span className="badge bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900">{lab.stale_faults + lab.stale_requests} waiting &gt; {staleAfter}d</span>}
        {healthOf(lab) === 'good' && <span className={cn('badge border-transparent', h.soft, h.text)}>All good</span>}
      </div>
    </Link>
  );
}

// ─── Aligned rows ─────────────────────────────────────────────────────────────

const FAULT_COLS = 'md:grid-cols-[52px_minmax(0,1fr)_124px_56px]';
const FAULT_COLS_ACT = 'md:grid-cols-[52px_minmax(0,1fr)_124px_56px_84px]';
const REQ_COLS = 'md:grid-cols-[minmax(0,1fr)_56px_84px]';

// ─── Administrator ───────────────────────────────────────────────────────────

const LAB_COLS = 'md:grid-cols-[minmax(130px,1fr)_minmax(0,1.6fr)_120px_96px_150px_168px]';

function AdminView({ data }: { data: AdminHome }) {
  const { totals, unassigned_work: unassigned, waiting_accounts: waiting, spending } = data;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Stat icon={Building2} label="Labs needing attention" value={totals.labs_needing_attention} sub={`of ${totals.labs} labs in the estate`}
          tone={totals.labs_needing_attention ? 'warn' : 'good'} />
        <Stat icon={Hourglass} label="Work nobody can progress" value={unassigned.faults + unassigned.requests}
          sub={`${unassigned.faults} faults · ${unassigned.requests} requests · ${unassigned.labs_without_assistant} ${unassigned.labs_without_assistant === 1 ? 'lab' : 'labs'} without an assistant`}
          tone={unassigned.faults + unassigned.requests ? 'bad' : 'good'} to="/app/people" />
        <Stat icon={UserPlus} label="Waiting for access" value={waiting.count} sub="accounts with no role yet" tone={waiting.count ? 'warn' : 'default'}
          to="/app/people?role=No%20Roles" />
        <Stat icon={IndianRupee} label="Spent this month" value={rupees(spending.this_month)}
          sub={`${rupees(spending.last_month)} last month · ${spending.pending_requests} requests to decide`} to="/app/requests?status=Pending" />
      </div>

      <Section title="Labs needing attention" count={data.labs_needing_attention.length} icon={Building2} tone="amber">
        {data.labs_needing_attention.length === 0 ? <Empty>Every lab is staffed and up to date.</Empty> : (
          <div>
            <div className={cn('tbl-head', LAB_COLS)}><span>Lab</span><span>Why</span><span>Open faults</span><span>Requests</span><span>Machines down</span><span /></div>
            {data.labs_needing_attention.map((lab) => (
              <div key={lab.id} className={cn('tbl-row', LAB_COLS)}>
                <span className="font-semibold text-slate-800 dark:text-slate-100 truncate basis-full md:basis-auto">{lab.name}</span>
                <span className="flex flex-wrap gap-1.5">{lab.attention.map((r) => <ReasonChip key={r} reason={r} />)}</span>
                <span className="text-sm tabular-nums">
                  <strong className="text-slate-800 dark:text-slate-100">{lab.open_faults}</strong>
                  {lab.stale_faults > 0 && <span className="text-red-600 dark:text-red-400 text-xs"> · {lab.stale_faults} stale</span>}
                </span>
                <span className="text-sm tabular-nums text-slate-700 dark:text-slate-300">{lab.pending_requests}</span>
                <span className="flex items-center gap-2 min-w-[120px]">
                  <HealthBar className="flex-1" stats={{ devices: lab.systems, online: 0, offline: lab.offline, broken: lab.non_functional }} />
                  <span className="text-xs tabular-nums text-slate-500 w-12 text-right">{lab.offline + lab.non_functional}/{lab.systems}</span>
                </span>
                <span className="flex justify-end gap-1.5 ml-auto md:ml-0">
                  {(!lab.has_assistant || !lab.has_incharge)
                    ? <Link to={`/app/people?lab=${lab.id}`} className="btn-secondary !py-1 !px-2.5 text-xs"><UserCog className="w-3.5 h-3.5" /> Staff</Link>
                    : <span className="hidden md:inline-block w-[74px]" />}
                  <Link to={lab.room_id ? `/app/layout/${lab.room_id}` : '/app/layout'} className="btn-ghost !py-1 !px-2.5 text-xs">Open</Link>
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title={`Faults open more than ${data.stale_after_days} days`} count={data.stale_faults.length} icon={AlertTriangle} tone="red"
          action={<Link to="/app/faults?status=open&sort=oldest" className="text-xs font-medium text-brand-600">All open faults</Link>}>
          {data.stale_faults.length === 0 ? <Empty>No stale faults.</Empty> : data.stale_faults.map((f) => (
            <div key={f.id} className={cn('tbl-row', FAULT_COLS)}>
              <RiskBadge risk={f.risk} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate"><MachineLink itemId={f.item_id}>{f.host}</MachineLink> <span className="text-slate-500 font-normal">· {f.lab ?? 'No lab'}</span></p>
                <p className="text-xs text-slate-500 truncate">{f.summary}</p>
              </div>
              <span><StatusBadge status={f.status} /></span>
              <span className="text-right"><Age days={f.age_days} staleAfter={data.stale_after_days} /></span>
            </div>
          ))}
        </Section>
        <Section title={`Requests waiting more than ${data.stale_after_days} days`} count={data.stale_requests.length} icon={Package} tone="sky"
          action={<Link to="/app/requests?status=Pending&sort=oldest" className="text-xs font-medium text-brand-600">All pending</Link>}>
          {data.stale_requests.length === 0 ? <Empty>No stale requests.</Empty> : data.stale_requests.map((r) => (
            <div key={r.id} className={cn('tbl-row', REQ_COLS)}>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{r.name} <span className="text-slate-400">×{r.quantity}</span></p>
                <p className="text-xs text-slate-500 truncate"><MachineLink itemId={r.item_id}>{r.host}</MachineLink> · {r.lab ?? 'No lab'} · {r.requested_by}</p>
              </div>
              <span className="text-right"><Age days={r.age_days} staleAfter={data.stale_after_days} /></span>
              <Link to={`/app/requests?highlight=${r.id}`} className="btn-secondary !py-1 !px-2.5 text-xs justify-self-end">Decide</Link>
            </div>
          ))}
        </Section>
      </div>

      {waiting.recent.length > 0 && (
        <Section title="Waiting for access" count={waiting.count} icon={Users} tone="violet"
          action={<Link to="/app/people?role=No%20Roles" className="text-xs font-medium text-brand-600">Manage</Link>}>
          {waiting.recent.map((u) => (
            <div key={u.id} className="tbl-row md:grid-cols-[minmax(0,1fr)_160px]">
              <span className="font-medium text-sm">{u.username}</span>
              <span className="text-xs text-slate-500 md:text-right">created {timeAgo(u.date_joined)}</span>
            </div>
          ))}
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
  const critical = data.faults.items.filter((f) => f.risk >= 4).length;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Stat icon={AlertTriangle} label="Open faults" value={data.faults.count} sub={`${critical} high or critical risk`} tone={critical ? 'bad' : data.faults.count ? 'warn' : 'good'} to="/app/faults?status=open&sort=risk" />
        <Stat icon={Package} label="Requests to decide" value={data.requests.count} sub="oldest first below" tone={data.requests.count ? 'warn' : 'good'} to="/app/requests?status=Pending" />
        <Stat icon={WifiOff} label="Machines not reporting" value={data.offline.count} sub="agent stopped sending" tone={data.offline.count ? 'warn' : 'good'} to="/app/machines" />
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-danger" onClick={() => setReportOpen(true)}><AlertTriangle className="w-4 h-4" /> Report fault</button>
        <button className="btn-secondary" onClick={() => setRaiseOpen(true)}><PlusCircle className="w-4 h-4" /> Request resource</button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <Section title="Open faults, most urgent first" count={data.faults.count} className="xl:col-span-2" icon={ListChecks} tone="red"
          action={<Link to="/app/faults?status=open&sort=risk" className="text-xs font-medium text-brand-600">All</Link>}>
          {data.faults.items.length === 0 ? <Empty>No open faults in your labs.</Empty> : (
            <div className="max-h-[560px] overflow-y-auto">
              {data.faults.items.map((f) => (
                <div key={f.id} className={cn('tbl-row', FAULT_COLS_ACT)}>
                  <RiskBadge risk={f.risk} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate"><MachineLink itemId={f.item_id}>{f.host}</MachineLink>
                      <span className="font-normal text-slate-500"> · {f.lab} · {f.type}</span></p>
                    <p className="text-xs text-slate-500 truncate">{f.summary}</p>
                  </div>
                  <span><StatusBadge status={f.status} /></span>
                  <span className="text-right"><Age days={f.age_days} staleAfter={data.stale_after_days} /></span>
                  <button className="btn-secondary !py-1 !px-2.5 text-xs justify-self-end" onClick={() => setFaultTarget({ id: f.id, host: f.host, status: f.status, risk: f.risk })}>Update</button>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title="Not reporting" count={data.offline.count} icon={WifiOff} tone="amber"
          action={<Link to="/app/machines" className="text-xs font-medium text-brand-600">Machines</Link>}>
          {data.offline.items.length === 0 ? <Empty>Every monitored machine is reporting.</Empty> : (
            <div className="max-h-[560px] overflow-y-auto">
              {data.offline.items.map((m) => (
                <div key={m.system_id} className="tbl-row md:grid-cols-[minmax(0,1fr)_auto]">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium truncate"><MachineLink itemId={m.item_id}>{m.host}</MachineLink></span>
                    <span className="block text-xs text-slate-500 truncate">{m.lab}</span>
                  </span>
                  <span className="text-xs text-slate-500 flex items-center gap-1 justify-self-end"><Clock className="w-3 h-3" />{m.last_seen ? timeAgo(m.last_seen) : 'never'}</span>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>

      <Section title="Pending requests, oldest first" count={data.requests.count} icon={Package} tone="sky"
        action={<Link to="/app/requests?status=Pending" className="text-xs font-medium text-brand-600">All</Link>}>
        {data.requests.items.length === 0 ? <Empty>No pending requests.</Empty> : data.requests.items.map((r) => (
          <div key={r.id} className={cn('tbl-row', REQ_COLS)}>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium truncate">{r.name} <span className="text-slate-400">×{r.quantity}</span></p>
              <p className="text-xs text-slate-500 truncate"><MachineLink itemId={r.item_id}>{r.host}</MachineLink> · {r.lab} · {r.requested_by}</p>
            </div>
            <span className="text-right"><Age days={r.age_days} staleAfter={data.stale_after_days} /></span>
            <button className="btn-secondary !py-1 !px-2.5 text-xs justify-self-end"
              onClick={() => setRequestTarget({ id: r.id, name: r.name, host: r.host, status: r.status, quantity: r.quantity })}>Decide</button>
          </div>
        ))}
      </Section>

      <div>
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 mb-3">Your labs</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {data.labs.map((lab) => <LabHealthCard key={lab.id} lab={lab} staleAfter={data.stale_after_days} />)}
        </div>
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
  const machines = data.labs.reduce((a, l) => a + l.systems, 0);
  const down = data.labs.reduce((a, l) => a + l.offline + l.non_functional, 0);
  const openMine = data.my_faults.filter((f) => ['unaddressed', 'in-progress', 'scheduled'].includes(f.status)).length;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Stat icon={Activity} label="Machines down" value={down} sub={`of ${machines} in your labs`} tone={down ? 'warn' : 'good'} />
        <Stat icon={AlertTriangle} label="My open faults" value={openMine} sub="reported by you, not yet resolved" tone={openMine ? 'warn' : 'good'} to="/app/faults" />
        <Stat icon={Package} label="My pending requests" value={data.my_requests.filter((r) => r.status === 'Pending').length} sub="waiting for a decision" to="/app/requests" />
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-danger" onClick={() => setReportOpen(true)}><AlertTriangle className="w-4 h-4" /> Report fault</button>
        <button className="btn-secondary" onClick={() => setRaiseOpen(true)}><PlusCircle className="w-4 h-4" /> Request resource</button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {data.labs.map((lab) => <LabHealthCard key={lab.id} lab={lab} staleAfter={data.stale_after_days} />)}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title="Faults I reported" count={data.my_faults.length} icon={AlertTriangle} tone="red" action={<Link to="/app/faults" className="text-xs font-medium text-brand-600">All</Link>}>
          {data.my_faults.length === 0 ? <Empty>Nothing reported recently.</Empty> : data.my_faults.map((f) => (
            <div key={f.id} className="tbl-row md:grid-cols-[minmax(0,1fr)_124px_96px]">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate"><MachineLink itemId={f.item_id}>{f.host}</MachineLink> <span className="font-normal text-slate-500">· {f.lab}</span></p>
                <p className="text-xs text-slate-500 truncate">{f.summary}</p>
              </div>
              <span><StatusBadge status={f.status} /></span>
              <span className="text-xs text-slate-500 md:text-right">{timeAgo(f.resolved_at ?? f.reported_at)}</span>
            </div>
          ))}
        </Section>
        <Section title="Requests I raised" count={data.my_requests.length} icon={Package} tone="sky" action={<Link to="/app/requests" className="text-xs font-medium text-brand-600">All</Link>}>
          {data.my_requests.length === 0 ? <Empty>Nothing requested recently.</Empty> : data.my_requests.map((r) => (
            <div key={r.id} className="tbl-row md:grid-cols-[minmax(0,1fr)_110px_96px]">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{r.name} <span className="text-slate-400">×{r.quantity}</span></p>
                <p className="text-xs text-slate-500 truncate">{r.host} · {r.lab}</p>
              </div>
              <span><StatusBadge status={r.status} /></span>
              <span className="text-xs text-slate-500 md:text-right">{timeAgo(r.provided_at ?? r.requested_at)}</span>
            </div>
          ))}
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
    Administrator: 'Here is what needs a decision across the estate.',
    'Lab Assistant': 'Here is your work queue for the labs you look after.',
    'Lab Incharge': 'Here is how your labs are doing, and where your reports stand.',
    'No Roles': '',
  }[role];

  return (
    <div className="space-y-6 animate-fade-in">
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-brand-900 to-indigo-900 text-white px-6 py-5 sm:px-8 shadow-xl shadow-brand-900/20">
        <div aria-hidden className="absolute -right-16 -top-20 w-80 h-80 rounded-full bg-sky-400/20 blur-3xl" />
        <div aria-hidden className="absolute right-40 -bottom-24 w-72 h-72 rounded-full bg-indigo-400/20 blur-3xl" />
        <div aria-hidden className="absolute inset-0 opacity-[0.07] bg-[linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] bg-[size:32px_32px]" />
        <div className="relative flex items-center gap-4">
          <div className="flex-1 min-w-0">
            <p className="text-sm text-sky-200/90">{greeting()}</p>
            <h1 className="text-2xl font-bold tracking-tight truncate">{user?.username}</h1>
            <p className="text-sm text-slate-300 mt-1">{subtitle}</p>
          </div>
          <button onClick={() => refetch()} className="w-10 h-10 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center" aria-label="Refresh">
            <RefreshCw className={cn('w-4 h-4', isFetching && 'animate-spin')} />
          </button>
        </div>
      </section>
      {isLoading || !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 animate-pulse">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-32 card" />)}
        </div>
      ) : data.role === 'Administrator' ? <AdminView data={data} />
        : data.role === 'Lab Assistant' ? <AssistantView data={data} />
          : <InchargeView data={data} />}
    </div>
  );
}
