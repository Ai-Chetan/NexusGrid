import useSingleFlight from '@/hooks/useSingleFlight';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CheckCircle2, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, labsApi, maintenanceApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn } from '@/lib/utils';
import PageHeader from '@/components/common/PageHeader';
import Modal from '@/components/common/Modal';
import EmptyState from '@/components/common/EmptyState';
import ErrorState from '@/components/common/ErrorState';
import { Section } from '@/components/work/bits';
import type { Lab, MaintenancePlan, MaintenancePlanInput, MaintenanceWindow } from '@/types';

const FREQUENCIES = [
  { days: 7, label: 'Weekly' },
  { days: 14, label: 'Every 2 weeks' },
  { days: 30, label: 'Monthly' },
  { days: 90, label: 'Quarterly' },
];

const fmtDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

function everyLabel(days: number) {
  return FREQUENCIES.find((f) => f.days === days)?.label ?? `Every ${days} days`;
}

/** Done / due state of the current window. Colour only when action is needed. */
function CurrentState({ plan }: { plan: MaintenancePlan }) {
  if (!plan.is_active) return <span className="text-xs text-slate-500">Paused</span>;
  const c = plan.current;
  if (!c) return <span className="text-xs text-slate-500">Starts {fmtDate(plan.start_date)}</span>;
  if (c.done && c.visit) {
    return (
      <span className="flex flex-col gap-0.5 min-w-0">
        <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" /> Done {fmtDate(c.visit.performed_on)} by {c.visit.performed_by}
        </span>
        {c.visit.notes && <span className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2" title={c.visit.notes}>“{c.visit.notes}”</span>}
      </span>
    );
  }
  const urgent = c.days_left <= 2;
  const when = c.days_left === 0 ? 'Due today' : c.days_left === 1 ? 'Due tomorrow' : `Due by ${fmtDate(c.end)} (${c.days_left} days)`;
  return <span className={cn('text-xs', urgent ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-slate-600 dark:text-slate-400')}>{when}</span>;
}

/** The last few windows as dots: done, missed, paused, open. */
function History({ windows }: { windows: MaintenanceWindow[] }) {
  if (!windows.length) return null;
  return (
    <span className="inline-flex items-center gap-1" aria-label="Recent check periods">
      {windows.map((w) => {
        const title = `${fmtDate(w.start)} – ${fmtDate(w.end)}: ${w.state === 'done' && w.visit
          ? `done ${fmtDate(w.visit.performed_on)} by ${w.visit.performed_by}${w.visit.notes ? ` — ${w.visit.notes}` : ''}`
          : w.state === 'missed' ? 'missed' : w.state === 'paused' ? 'paused' : 'open'}`;
        return (
          <span key={w.start} title={title} aria-label={title} role="img"
            className={cn('w-2.5 h-2.5 rounded-full',
              w.state === 'done' ? 'bg-emerald-500' : w.state === 'missed' ? 'bg-red-500'
                : w.state === 'paused' ? 'bg-slate-300 dark:bg-slate-600' : 'ring-1 ring-inset ring-slate-300 dark:ring-slate-600')} />
        );
      })}
    </span>
  );
}

function LogCheck({ plan, onClose }: { plan: MaintenancePlan; onClose: () => void }) {
  const qc = useQueryClient();
  const [notes, setNotes] = useState('');
  const mutation = useMutation({
    mutationFn: () => maintenanceApi.complete(plan.id, notes),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['maintenance'] });
      qc.invalidateQueries({ queryKey: ['home'] });
      toast.success('Check logged');
      onClose();
    },
    onError: (e) => toast.error(apiError(e, 'Could not log the check')),
  });
  return (
    <Modal open onClose={onClose} title={`${plan.title} · ${plan.lab_name}`} size="sm">
      <div className="space-y-4">
        {plan.checklist && (
          <div>
            <p className="label text-xs">Checklist</p>
            <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3">{plan.checklist}</p>
          </div>
        )}
        <textarea className="input resize-none" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
          placeholder="What did you find or fix? (optional)" aria-label="Notes" />
        <p className="text-xs text-slate-500">Logged as done today. This covers the period ending {plan.current && fmtDate(plan.current.end)}.</p>
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-primary flex-1" disabled={mutation.isPending} onClick={() => mutation.mutate()}>Mark done</button>
        </div>
      </div>
    </Modal>
  );
}

function PlanForm({ plan, labs, onClose }: { plan: MaintenancePlan | null; labs: Lab[]; onClose: () => void }) {
  const qc = useQueryClient();
  const today = new Date().toISOString().slice(0, 10);
  const [lab, setLab] = useState<number | ''>(plan?.lab_id ?? '');
  const [title, setTitle] = useState(plan?.title ?? '');
  const [checklist, setChecklist] = useState(plan?.checklist ?? '');
  const [frequency, setFrequency] = useState(plan?.frequency_days ?? 30);
  const [startDate, setStartDate] = useState(plan?.start_date ?? today);
  const preset = FREQUENCIES.some((f) => f.days === frequency);
  const [custom, setCustom] = useState(!preset);
  // Logged checks fix the schedule; the server refuses changes to it.
  const scheduleLocked = !!plan && plan.recent.some((w) => w.visit);

  const once = useSingleFlight();
  const mutation = useMutation({
    mutationFn: () => {
      const body: MaintenancePlanInput = { lab: Number(lab), title, checklist, frequency_days: frequency, start_date: startDate };
      return plan ? maintenanceApi.update(plan.id, body) : maintenanceApi.create(body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['maintenance'] });
      toast.success(plan ? 'Check updated' : 'Check scheduled');
      onClose();
    },
    onError: (e) => toast.error(apiError(e, 'Could not save')),
  });
  const valid = lab !== '' && title.trim() && frequency >= 1 && frequency <= 365 && startDate;

  return (
    <Modal open onClose={onClose} title={plan ? 'Edit scheduled check' : 'Schedule a maintenance check'} size="md">
      <div className="space-y-4">
        <div>
          <label className="label text-xs" htmlFor="mp-lab">Lab</label>
          <select id="mp-lab" className="input" value={lab} disabled={!!plan} onChange={(e) => setLab(e.target.value ? Number(e.target.value) : '')}>
            <option value="">Select a lab…</option>
            {labs.map((l) => <option key={l.id} value={l.id}>{l.lab_name}</option>)}
          </select>
        </div>
        <div>
          <label className="label text-xs" htmlFor="mp-title">Check</label>
          <input id="mp-title" className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Preventive hardware check" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label text-xs" htmlFor="mp-freq">How often</label>
            <select id="mp-freq" className="input" disabled={scheduleLocked} value={custom ? 'custom' : frequency}
              onChange={(e) => {
                if (e.target.value === 'custom') { setCustom(true); return; }
                setCustom(false); setFrequency(Number(e.target.value));
              }}>
              {FREQUENCIES.map((f) => <option key={f.days} value={f.days}>{f.label}</option>)}
              <option value="custom">Custom…</option>
            </select>
            {custom && (
              <input type="number" min={1} max={365} className="input mt-2" disabled={scheduleLocked} value={frequency}
                onChange={(e) => setFrequency(Number(e.target.value))} aria-label="Every how many days" />
            )}
          </div>
          <div>
            <label className="label text-xs" htmlFor="mp-start">First period starts</label>
            <input id="mp-start" type="date" className="input" disabled={scheduleLocked} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
        </div>
        {scheduleLocked && (
          <p className="text-xs text-slate-500">Checks have been logged against this schedule, so its dates are fixed. Pause it and schedule a new one to change them.</p>
        )}
        <div>
          <label className="label text-xs" htmlFor="mp-list">Checklist (optional)</label>
          <textarea id="mp-list" className="input resize-none" rows={4} value={checklist} onChange={(e) => setChecklist(e.target.value)}
            placeholder={'Clean dust from CPUs\nCheck cables and peripherals\nRun disk and antivirus scans'} />
        </div>
        <p className="text-xs text-slate-500">
          The lab's assistant must log this check once in every period. A period that ends without it counts as missed
          on that assistant's performance score.
        </p>
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-primary flex-1" disabled={!valid || mutation.isPending} onClick={() => once(() => mutation.mutateAsync())}>
            {plan ? 'Save' : 'Schedule'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default function MaintenancePage() {
  const { isAdmin, isAssistant, isIncharge } = useAbilities();
  const qc = useQueryClient();
  const [logTarget, setLogTarget] = useState<MaintenancePlan | null>(null);
  const [formTarget, setFormTarget] = useState<MaintenancePlan | 'new' | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MaintenancePlan | null>(null);

  const { data: plans, isLoading, isError, refetch } = useQuery({ queryKey: ['maintenance'], queryFn: maintenanceApi.plans });
  const { data: labs = [] } = useQuery({ queryKey: ['labs'], queryFn: labsApi.list, enabled: isAdmin });

  const toggle = useMutation({
    mutationFn: (p: MaintenancePlan) => maintenanceApi.update(p.id, { is_active: !p.is_active }),
    onSuccess: (_, p) => { qc.invalidateQueries({ queryKey: ['maintenance'] }); toast.success(p.is_active ? 'Check paused' : 'Check resumed'); },
    onError: (e) => toast.error(apiError(e, 'Could not update')),
  });
  const remove = useMutation({
    mutationFn: (id: number) => maintenanceApi.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['maintenance'] }); toast.success('Check deleted'); setDeleteTarget(null); },
    onError: (e) => toast.error(apiError(e, 'Could not delete')),
  });

  const byLab = useMemo(() => {
    const groups = new Map<string, MaintenancePlan[]>();
    for (const p of plans ?? []) groups.set(p.lab_name, [...(groups.get(p.lab_name) ?? []), p]);
    return [...groups.entries()];
  }, [plans]);

  const title = isAssistant ? 'Maintenance checks' : 'Maintenance';
  const description = isAdmin
    ? 'Recurring preventive checks per lab. Assistants log each one; missed periods count against their performance score.'
    : isAssistant ? 'Log each check once in its period. Checks done on time raise your performance score.'
      : 'Preventive checks scheduled for your labs, and whether they are being done.';

  return (
    <div className="space-y-4 animate-fade-in">
      <PageHeader title={title} description={description} icon={CalendarCheck}
        actions={isAdmin ? <button className="btn-primary" onClick={() => setFormTarget('new')}><Plus className="w-4 h-4" /> Schedule check</button> : undefined} />

      {isError ? <div className="card"><ErrorState message="Could not load maintenance checks." onRetry={refetch} /></div>
        : isLoading ? <div className="card h-48 animate-pulse" />
          : !byLab.length ? (
            <div className="card">
              <EmptyState icon={<CalendarCheck className="w-7 h-7" />} title="No checks scheduled"
                description={isAdmin ? 'Schedule a recurring check for a lab to start tracking maintenance.' : 'An administrator has not scheduled any checks for your labs yet.'} />
            </div>
          ) : byLab.map(([lab, items]) => (
            <Section key={lab} title={lab} count={items.length}>
              <div>
                {items.map((p) => (
                  <div key={p.id} className={cn('tbl-row md:grid-cols-[minmax(0,1fr)_220px_110px_auto]', !p.is_active && 'opacity-60')}>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">{p.title}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {everyLabel(p.frequency_days)} · {p.assistant ? `assistant ${p.assistant}` : 'no assistant assigned'}
                      </p>
                    </div>
                    <CurrentState plan={p} />
                    <History windows={p.recent} />
                    <div className="flex items-center justify-end gap-1">
                      {isAssistant && p.is_active && p.current && !p.current.done && (
                        <button className="btn-primary !py-1 !px-2.5 text-xs" onClick={() => setLogTarget(p)}>Mark done</button>
                      )}
                      {isAdmin && (
                        <>
                          <button className="btn-ghost !p-1.5" title="Edit" aria-label="Edit" onClick={() => setFormTarget(p)}><Pencil className="w-3.5 h-3.5" /></button>
                          <button className="btn-ghost !p-1.5" title={p.is_active ? 'Pause' : 'Resume'} aria-label={p.is_active ? 'Pause' : 'Resume'}
                            disabled={toggle.isPending} onClick={() => toggle.mutate(p)}>
                            {p.is_active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          </button>
                          <button className="btn-ghost !p-1.5 text-red-500" title="Delete" aria-label="Delete" onClick={() => setDeleteTarget(p)}><Trash2 className="w-3.5 h-3.5" /></button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          ))}

      {(isIncharge || isAssistant) && !!byLab.length && (
        <p className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />done in its period</span>
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-red-500" />missed</span>
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full ring-1 ring-inset ring-slate-300" />current period</span>
        </p>
      )}

      {logTarget && <LogCheck plan={logTarget} onClose={() => setLogTarget(null)} />}
      {formTarget && <PlanForm plan={formTarget === 'new' ? null : formTarget} labs={labs} onClose={() => setFormTarget(null)} />}
      {deleteTarget && (
        <Modal open onClose={() => setDeleteTarget(null)} title="Delete this check?" size="sm">
          <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">
            <strong>{deleteTarget.title}</strong> and every check logged against it will be removed permanently.
            Pausing it instead keeps the log. Either way, it stops counting toward performance scores.
          </p>
          <div className="flex gap-2">
            <button className="btn-secondary flex-1" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="btn-danger flex-1" disabled={remove.isPending} onClick={() => remove.mutate(deleteTarget.id)}>Delete</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
