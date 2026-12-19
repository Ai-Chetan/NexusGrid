import AgentDownloadButton from '@/components/work/AgentDownloadButton';
/**
 * One machine. Everyone with access to its lab sees its status, open work and
 * QR code, and lab staff can report against it (this is where a scanned QR
 * code lands). Admins and assistants also get telemetry history and uptime.
 */
import { Suspense, lazy, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, ChevronDown, Clock, Cpu, Download, HardDrive, KeyRound, MemoryStick, Monitor, Network, PackagePlus, Power, QrCode, RefreshCw, Timer, Zap } from 'lucide-react';
import { Meter } from '@/components/common/viz';
import { IconTile } from '@/components/common/PageHeader';
import toast from 'react-hot-toast';
import { apiError, faultsApi, layoutApi, monitoringApi, resourcesApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn, timeAgo } from '@/lib/utils';
import ErrorState from '@/components/common/ErrorState';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import StatusBadge from '@/components/common/StatusBadge';
import Sparkline from '@/components/common/Sparkline';
import { RiskBadge, Section, Empty } from '@/components/work/bits';
import { ActionLog, RunActionModal } from '@/components/work/RemoteActions';
import ActivitySection from './ActivitySection';
import { FaultStatusModal, ReportIssueModal, RequestStatusModal, type FaultLike, type RequestLike } from '@/components/work/WorkModals';
import type { BreadcrumbItem, FaultReport, LayoutItem, MonitoringHistoryResponse, PaginatedResponse, ResourceRequest, SystemInfo } from '@/types';

// Charts + PDF for the uptime drill-down load only when someone opens it.
const UptimeDrillDown = lazy(() => import('@/components/analytics/UptimeDrillDown').then((m) => ({ default: m.UptimeDrillDown })));

const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(0)}%`);
const gb = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)} GB`);
function duration(seconds: number | null | undefined) {
  if (seconds == null) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function Metric({ label, value, sub, warn, icon: Icon, meter }: { label: string; value: string; sub?: string; warn?: boolean; icon: React.ElementType; meter?: number | null }) {
  return (
    <div className="card p-4 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
        <Icon className={cn('w-4 h-4', warn ? 'text-red-500' : 'text-slate-400')} />
      </div>
      <p className={cn('text-2xl font-bold tabular-nums leading-none', warn ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white')}>{value}</p>
      {meter !== undefined && <Meter value={meter} />}
      {sub && <p className="text-[11px] text-slate-500 truncate" title={sub}>{sub}</p>}
    </div>
  );
}

function QrDialog({ code, title, location, onClose }: { code: string; title: string; location: string; onClose: () => void }) {
  const { data: url } = useQuery({
    queryKey: ['qr', code],
    queryFn: async () => (await import('qrcode')).default.toDataURL(code, { width: 320, margin: 2, errorCorrectionLevel: 'M' }),
    staleTime: Infinity,
  });
  const download = async () => {
    if (!url) return;
    const { downloadQrPrintSheet } = await import('@/lib/qrPrint');
    await downloadQrPrintSheet({ locationLine: location, fileNameBase: title, entries: [{ roomName: location, hostName: title, uniqueCode: code, qrDataUrl: url }] });
  };
  return (
    <Modal open onClose={onClose} title={title} size="sm">
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-white">
          {url ? <img src={url} alt={`QR code ${code}`} className="w-full" /> : <div className="h-64" />}
          <p className="text-xs text-center text-slate-500 mt-2">{code}</p>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Close</button>
          <button className="btn-primary flex-1" onClick={download} disabled={!url}><Download className="w-4 h-4" /> Printable PDF</button>
        </div>
      </div>
    </Modal>
  );
}

function reportedToday(timestamp: string) {
  return new Date(timestamp).toDateString() === new Date().toDateString();
}

export default function SystemDetailPage() {
  const { itemId } = useParams<{ itemId: string }>();
  const id = Number(itemId);
  const qc = useQueryClient();
  const { canHandleFaults, canHandleRequests, canSetMachineStatus, canSeeTelemetryHistory, isAdmin, isAssistant, isIncharge } = useAbilities();
  const [dialog, setDialog] = useState<null | 'qr' | 'issue' | 'fault' | 'request' | 'action' | 'reset'>(null);
  const [faultTarget, setFaultTarget] = useState<FaultLike | null>(null);
  const [requestTarget, setRequestTarget] = useState<RequestLike | null>(null);
  const [showUptime, setShowUptime] = useState(false);

  const { data: item, isLoading, isError, error, refetch } = useQuery<LayoutItem>({
    queryKey: ['layout-item', id],
    queryFn: () => layoutApi.getItem(id).then((r) => r.data),
    enabled: Number.isFinite(id),
    retry: false,
  });
  const { data: crumbs = [] } = useQuery<BreadcrumbItem[]>({
    queryKey: ['layout-breadcrumb', id],
    queryFn: () => layoutApi.getBreadcrumb(id).then((r) => r.data),
    enabled: !!item,
  });
  const { data: latest, isFetching: latestFetching, isLoading: latestLoading, isError: latestError, refetch: refetchLatest } = useQuery<SystemInfo | null>({
    queryKey: ['item-monitoring', id],
    queryFn: () => layoutApi.getItemMonitoring(id).then((r) => r.data).catch((e) => {
      if (e?.response?.status === 404) return null;   // no agent on this machine yet
      throw e;
    }),
    enabled: !!item,
    refetchInterval: 30_000,
  });
  const { data: history } = useQuery<MonitoringHistoryResponse>({
    queryKey: ['item-monitoring-history', id],
    queryFn: () => layoutApi.getItemMonitoringHistory(id, 120).then((r) => r.data),
    enabled: !!item && canSeeTelemetryHistory && !!latest,
    staleTime: 5 * 60_000,
  });
  const { data: work } = useQuery({
    queryKey: ['system-work', id],
    queryFn: async () => {
      const [f, r] = await Promise.all([
        faultsApi.list({ item_id: id, status: 'open', page_size: 50, sort: 'risk' }).then((x) => x.data as PaginatedResponse<FaultReport>),
        resourcesApi.list({ item_id: id, status: 'Pending', page_size: 50 }).then((x) => x.data as PaginatedResponse<ResourceRequest>),
      ]);
      return { faults: f.results, requests: r.results };
    },
    enabled: !!item,
  });
  const setStatus = useMutation({
    mutationFn: (status: string) => layoutApi.updateSystemStatus(item!.system_id!, status),
    onSuccess: () => { toast.success('Status updated'); qc.invalidateQueries({ queryKey: ['layout-item', id] }); qc.invalidateQueries({ queryKey: ['layout-view'] }); },
    onError: (e) => toast.error(apiError(e, 'Could not update the status')),
  });

  const resetAgent = useMutation({
    mutationFn: () => monitoringApi.resetAgent(id),
    onSuccess: () => { toast.success('Agent reset. Run the installer on the computer again.'); setDialog(null); qc.invalidateQueries({ queryKey: ['item-monitoring', id] }); },
    onError: (e) => toast.error(apiError(e, 'Could not reset the agent')),
  });

  if (!Number.isFinite(id)) return <ErrorState message="Invalid machine." />;
  if (isError) {
    return (error as { response?: { status?: number } })?.response?.status === 404
      ? <EmptyState title="Machine not found" description="It does not exist or is outside your labs." action={<Link to="/app/layout" className="btn-primary">Back to layout</Link>} />
      : <ErrorState message="Could not load this machine." onRetry={refetch} />;
  }
  if (isLoading || !item) return <div className="card h-64 animate-pulse" />;

  const room = [...crumbs].reverse().find((c) => c.item_type === 'room');
  const location = [item.lab_name ?? room?.name].filter(Boolean).join(' • ') || 'Lab';
  const online = latest?.health_state === 'online';
  const system = item.system_id ? { id: item.system_id, host_name: item.name } : null;
  const gpu = latest?.gpu_stats?.[0];
  const points = history?.history ?? [];

  return (
    <div className="space-y-4 animate-fade-in">
      <Link to={room ? `/app/layout/${room.id}` : '/app/layout'} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand-600">
        <ArrowLeft className="w-4 h-4" /> {room?.name ?? 'Layout'}
      </Link>

      <div className="card p-5 flex flex-col sm:flex-row sm:items-center gap-4">
        <IconTile icon={Monitor} tone={online ? 'emerald' : latest ? 'red' : 'slate'} size="lg" />
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100 truncate">{item.name}</h1>
          <p className="text-sm text-slate-500 flex flex-wrap items-center gap-2 mt-1">
            <span className={cn('inline-flex items-center gap-1', online ? 'text-emerald-600' : 'text-slate-500')}>
              <span className={cn('w-2 h-2 rounded-full', online ? 'bg-emerald-500' : latest ? 'bg-red-500' : 'bg-slate-400')} />
              {latestLoading ? 'Checking…' : latestError ? 'Monitoring unavailable' : latest ? (online ? 'Online' : `Not reporting · last seen ${timeAgo(latest.timestamp)}`) : 'No monitoring agent'}
            </span>
            <span>· {location}</span>
            {item.status && <StatusBadge status={item.status} />}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isIncharge && system && (
            <button className="btn-danger" onClick={() => setDialog('issue')}><AlertTriangle className="w-4 h-4" /> Report an issue</button>
          )}
          {isAssistant && system && (
            <>
              <button className="btn-danger" onClick={() => setDialog('fault')}><AlertTriangle className="w-4 h-4" /> Report fault</button>
              <button className="btn-secondary" onClick={() => setDialog('request')}><PackagePlus className="w-4 h-4" /> Request</button>
            </>
          )}
          {system && item.item_type === 'computer' && latest?.can_run_actions && (
            <button className="btn-secondary" disabled={!online || !latest.agent_enrolled} onClick={() => setDialog('action')}
              title={!latest.agent_enrolled ? 'Install the current agent on this computer first' : online ? undefined : 'This computer is not reporting'}>
              <Power className="w-4 h-4" /> Action
            </button>
          )}
          {item.unique_code && <button className="btn-secondary" onClick={() => setDialog('qr')}><QrCode className="w-4 h-4" /> QR</button>}
          {canSetMachineStatus && system && (
            <select className="input !w-auto" value={item.status ?? ''} onChange={(e) => setStatus.mutate(e.target.value)} disabled={setStatus.isPending} aria-label="Working status">
              <option value="active">Active</option><option value="inactive">Inactive</option><option value="non-functional">Non-functional</option>
            </select>
          )}
        </div>
      </div>
      {!system && <p className="text-xs text-amber-600">This item has no machine record, so faults and requests cannot be filed against it.</p>}

      {/* Current health */}
      {latest ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          <Metric icon={Cpu} label="CPU" value={pct(latest.cpu_usage)} meter={latest.cpu_usage} sub={latest.processor ?? undefined} warn={(latest.cpu_usage ?? 0) > 85} />
          <Metric icon={MemoryStick} label="Memory" value={pct(latest.memory_usage_percent)} meter={latest.memory_usage_percent} sub={`${gb(latest.memory_used)} of ${gb(latest.memory_total)}`} warn={(latest.memory_usage_percent ?? 0) > 85} />
          <Metric icon={HardDrive} label="Disk" value={pct(latest.disk_usage_percent)} meter={latest.disk_usage_percent} sub={`${gb(latest.disk_free)} free`} warn={(latest.disk_usage_percent ?? 0) > 85} />
          {gpu ? <Metric icon={Zap} label="GPU" value={pct(gpu.gpu_load_percent)} meter={gpu.gpu_load_percent} sub={gpu.gpu_name} /> : <Metric icon={Network} label="IP address" value={latest.ip_address ?? '—'} />}
          {/* The stored figure is for the day of the last report; a silent machine has not been on today. */}
          <Metric icon={Timer} label="On today" value={reportedToday(latest.timestamp) ? duration(latest.today_uptime_seconds) : duration(0)} />
          <Metric icon={Clock} label="Last report"
            value={reportedToday(latest.timestamp) ? new Date(latest.timestamp).toLocaleTimeString()
              : new Date(latest.timestamp).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            sub={latestFetching ? 'refreshing…' : 'refreshes every 30s'} />
        </div>
      ) : latestLoading ? (
        <div className="card h-24 animate-pulse" />
      ) : latestError ? (
        <ErrorState message="Could not load this machine's monitoring data." onRetry={refetchLatest} />
      ) : (
        <div className="card p-4 text-sm text-slate-500 flex flex-wrap items-center justify-between gap-3">
          <span>No telemetry yet. Install the monitoring agent on this machine to see its health here.</span>
          {(isAdmin || isAssistant) && item.item_type === 'computer' && <AgentDownloadButton className="!py-1.5" />}
        </div>
      )}

      {/* Open work on this machine */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Section title="Open faults" count={work?.faults.length}>
          {!work?.faults.length ? <Empty>No open faults{isIncharge ? ' that you reported' : ''}.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {work.faults.map((f) => (
                <li key={f.fault_id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <RiskBadge risk={f.risk_factor} />
                  <div className="min-w-0 flex-1"><p className="truncate">{f.description}</p><p className="text-xs text-slate-500">{f.fault_type} · {f.reported_by_username} · {timeAgo(f.reported_at)}</p></div>
                  <StatusBadge status={f.status} />
                  {canHandleFaults && <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setFaultTarget({ id: f.fault_id, host: item.name, status: f.status, risk: f.risk_factor })}>Update</button>}
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Pending requests" count={work?.requests.length}>
          {!work?.requests.length ? <Empty>No pending requests.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-700/50">
              {work.requests.map((r) => (
                <li key={r.resource_id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                  <div className="min-w-0 flex-1"><p className="truncate font-medium">{r.resource_name} ×{r.quantity}</p><p className="text-xs text-slate-500">{r.requested_by_username} · {timeAgo(r.requested_at)}</p></div>
                  {canHandleRequests && (isAdmin || !r.forwarded) && <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setRequestTarget({ id: r.resource_id, name: r.resource_name, host: item.name, status: r.status, quantity: r.quantity, cost: Number(r.cost), forwarded: !!r.forwarded })}>Decide</button>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {/* History (admins and assistants) */}
      {canSeeTelemetryHistory && latest && (
        <Section title="Last 120 reports" action={<button className="btn-ghost !p-1" aria-label="Refresh history" onClick={() => qc.invalidateQueries({ queryKey: ['item-monitoring-history', id] })}><RefreshCw className="w-3.5 h-3.5" /></button>}>
          <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
            <Sparkline label="CPU" values={points.map((p) => p.cpu_usage)} className="stroke-red-500" />
            <Sparkline label="Memory" values={points.map((p) => p.memory_usage_percent)} className="stroke-blue-500" />
            <Sparkline label="Disk" values={points.map((p) => p.disk_usage_percent)} className="stroke-violet-500" />
          </div>
        </Section>
      )}

      {canSeeTelemetryHistory && latest && <ActivitySection itemId={id} tracked={!!latest.activity_tracked} enrolled={!!latest.agent_enrolled} />}

      {canSeeTelemetryHistory && latest?.agent_enrolled && (
        <Section title="Actions" action={isAdmin && (
          <button className="btn-ghost !py-1 !px-2 text-xs" onClick={() => setDialog('reset')}><KeyRound className="w-3.5 h-3.5" /> Reset agent</button>
        )}>
          <ActionLog itemId={id} />
          {latest.agent_version != null && (
            <p className="px-5 py-2 text-xs text-slate-500 border-t border-slate-100 dark:border-slate-800">
              Agent version {latest.agent_version}
              {latest.agent_state === 'waiting' && ' · an update is waiting; computers check about once an hour'}
              {latest.agent_state === 'failed' && <span className="text-red-600 dark:text-red-400"> · the latest update did not work here, so this version was put back</span>}
            </p>
          )}
        </Section>
      )}

      {canSeeTelemetryHistory && latest && (
        <div className="card">
          <button className="w-full px-4 py-3 flex items-center justify-between text-sm font-semibold" onClick={() => setShowUptime((v) => !v)} aria-expanded={showUptime}>
            Uptime history <ChevronDown className={cn('w-4 h-4 transition-transform', showUptime && 'rotate-180')} />
          </button>
          {showUptime && (
            <div className="px-4 pb-4">
              <Suspense fallback={<p className="text-sm text-slate-500">Loading…</p>}>
                <UptimeDrillDown itemId={id} hostname={item.name} />
              </Suspense>
            </div>
          )}
        </div>
      )}

      {latest && (
        <details className="card group">
          <summary className="px-4 py-3 text-sm font-semibold cursor-pointer list-none flex items-center justify-between">
            Specifications <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
          </summary>
          <dl className="px-4 pb-4 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
            {([
              ['Host name', latest.hostname], ['IP address', latest.ip_address], ['OS', [latest.system, latest.release].filter(Boolean).join(' ')],
              ['Processor', latest.processor], ['Cores', `${latest.cpu_physical_cores ?? '?'} physical / ${latest.cpu_total_cores ?? '?'} logical`],
              ['Memory', gb(latest.memory_total)], ['Disk', gb(latest.disk_total)],
              ...(gpu ? [['GPU', `${gpu.gpu_name}${gpu.gpu_temperature != null ? ` · ${gpu.gpu_temperature}°C` : ''}`]] : []),
              ...(isAssistant || canSeeTelemetryHistory ? [['Signed in', latest.logged_in_users || '—']] : []),
            ] as [string, string | null][]).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 border-b border-slate-100 dark:border-slate-800 py-1">
                <dt className="text-slate-500">{k}</dt><dd className="text-right text-slate-800 dark:text-slate-200 break-words">{v || '—'}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      {dialog === 'qr' && item.unique_code && <QrDialog code={item.unique_code} title={item.name} location={location} onClose={() => setDialog(null)} />}
      {dialog === 'action' && system && <RunActionModal targets={[{ id: system.id, name: item.name }]} onClose={() => setDialog(null)} />}
      {dialog === 'reset' && (
        <Modal open onClose={() => setDialog(null)} title={`Reset the agent on ${item.name}?`} size="sm">
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-400">Do this when the computer was reinstalled or its token may have leaked. It stops reporting until the installer is run on it again.</p>
            <div className="flex gap-2">
              <button className="btn-secondary flex-1" onClick={() => setDialog(null)}>Cancel</button>
              <button className="btn-danger flex-1" disabled={resetAgent.isPending} onClick={() => resetAgent.mutate()}>Reset</button>
            </div>
          </div>
        </Modal>
      )}
      <ReportIssueModal open={dialog === 'issue'} onClose={() => setDialog(null)} system={system} />
      <ReportIssueModal kind="fault" open={dialog === 'fault'} onClose={() => setDialog(null)} system={system} showRisk />
      <ReportIssueModal kind="resource" open={dialog === 'request'} onClose={() => setDialog(null)} system={system} />
      <FaultStatusModal fault={faultTarget} onClose={() => setFaultTarget(null)} />
      <RequestStatusModal request={requestTarget} onClose={() => setRequestTarget(null)} />
    </div>
  );
}
