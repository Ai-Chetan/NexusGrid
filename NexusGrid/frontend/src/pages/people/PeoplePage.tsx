/**
 * Administrator: everything about who can do what. Accounts are only created
 * here (there is no public signup), with their role and labs in one step.
 */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Copy, KeyRound, Loader2, Plus, PlusCircle, Search, Shield, Trash2, UserCog, Users, Wrench, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, labsApi, privilegesApi, usersApi, type NewAssignment } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import PageHeader, { IconTile } from '@/components/common/PageHeader';
import Modal from '@/components/common/Modal';
import ErrorState from '@/components/common/ErrorState';
import EmptyState from '@/components/common/EmptyState';
import { AssignModal } from '@/pages/layout/LayoutModals';
import type { Lab, LabAssignment, Role, User } from '@/types';

const ROLES: Role[] = ['Administrator', 'Lab Incharge', 'Lab Assistant', 'No Roles'];
const ROLE_TONE: Record<Role, string> = {
  Administrator: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800',
  'Lab Incharge': 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-900/30 dark:text-violet-300 dark:border-violet-800',
  'Lab Assistant': 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800',
  'No Roles': 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800',
};
const USER_COLS = 'md:grid-cols-[minmax(0,1.2fr)_160px_minmax(0,1fr)_200px]';
const roleLabel = (r: Role) => (r === 'No Roles' ? 'Waiting for access' : r);
const roleType = (r: Role): 'incharge' | 'assistant' | null => (r === 'Lab Incharge' ? 'incharge' : r === 'Lab Assistant' ? 'assistant' : null);

function invalidate(qc: ReturnType<typeof useQueryClient>) {
  for (const k of ['people', 'labs', 'privileges-stats', 'assignments', 'layout-view', 'home']) qc.invalidateQueries({ queryKey: [k] });
}

function RoleBadge({ role }: { role: Role }) {
  return <span className={cn('badge', ROLE_TONE[role])}>{roleLabel(role)}</span>;
}

function randomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const buf = new Uint32Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

// ─── Create account ───────────────────────────────────────────────────────────

function CreateAccount({ labs, onClose }: { labs: Lab[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(randomPassword);
  const [role, setRole] = useState<Role>('Lab Assistant');
  const [labIds, setLabIds] = useState<number[]>([]);
  const [labFilter, setLabFilter] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const rt = roleType(role);
  const mutation = useMutation({
    mutationFn: () => usersApi.create({
      username: username.trim(), email: email.trim(), password, role,
      assignments: rt ? labIds.map((lab): NewAssignment => ({ lab, role_type: rt })) : [],
    }),
    onSuccess: () => {
      invalidate(qc);
      const labNames = labs.filter((l) => labIds.includes(l.id)).map((l) => l.lab_name).join(', ');
      setCreated(`NexusGrid account\nSign in: ${window.location.origin}/login\nUsername: ${username.trim()}\nPassword: ${password}\nRole: ${role}${labNames ? `\nLabs: ${labNames}` : ''}\n\nYou can change the password from your profile after signing in.`);
    },
    onError: (e) => toast.error(apiError(e, 'Could not create the account')),
  });
  if (created) {
    return (
      <Modal open onClose={onClose} title="Account created">
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">Send these details to the person. The password is not shown again; they can reset it any time with “Forgot password”.</p>
          <pre className="text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-4 whitespace-pre-wrap font-mono">{created}</pre>
          <div className="flex gap-2 justify-end">
            <button className="btn-secondary" onClick={() => { void navigator.clipboard.writeText(created); toast.success('Copied'); }}><Copy className="w-4 h-4" /> Copy</button>
            <button className="btn-primary" onClick={onClose}>Done</button>
          </div>
        </div>
      </Modal>
    );
  }
  const shownLabs = labs.filter((l) => l.lab_name.toLowerCase().includes(labFilter.toLowerCase()));
  return (
    <Modal open onClose={onClose} title="Create account" size="lg">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label" htmlFor="new-username">Username</label><input id="new-username" className="input" value={username} onChange={(e) => setUsername(e.target.value)} minLength={3} required autoFocus /></div>
          <div><label className="label" htmlFor="new-email">Email</label><input id="new-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
        </div>
        <div>
          <label className="label" htmlFor="new-password">Initial password</label>
          <div className="flex gap-2">
            <input id="new-password" className="input font-mono" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
            <button type="button" className="btn-secondary" onClick={() => setPassword(randomPassword())} title="Generate"><KeyRound className="w-4 h-4" /></button>
          </div>
        </div>
        <div>
          <span className="label">Role</span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {ROLES.map((r) => (
              <button type="button" key={r} onClick={() => setRole(r)} aria-pressed={role === r}
                className={cn('px-3 py-2 rounded-lg border text-sm text-left', role === r ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/30' : 'border-slate-200 dark:border-slate-700')}>
                {roleLabel(r)}
              </button>
            ))}
          </div>
        </div>
        {rt && (
          <div>
            <span className="label">Labs ({labIds.length} selected)</span>
            {labs.length > 8 && <input className="input mb-2" placeholder="Filter labs" value={labFilter} onChange={(e) => setLabFilter(e.target.value)} aria-label="Filter labs" />}
            <div className="max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
              {shownLabs.map((l) => {
                const holder = rt === 'incharge' ? l.current_incharge : l.current_assistant;
                return (
                  <label key={l.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
                    <input type="checkbox" checked={labIds.includes(l.id)} onChange={(e) => setLabIds((ids) => (e.target.checked ? [...ids, l.id] : ids.filter((x) => x !== l.id)))} />
                    <span className="flex-1">{l.lab_name}</span>
                    {holder && <span className="text-xs text-slate-500">now: {holder.username}</span>}
                  </label>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">If a lab is already at its limit, nothing is created and you are told which lab.</p>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={mutation.isPending}>{mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlusCircle className="w-4 h-4" />} Create</button>
        </div>
      </form>
    </Modal>
  );
}

/** Today as YYYY-MM-DD in local time. */
const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

// ─── Change role ──────────────────────────────────────────────────────────────

function ChangeRole({ user, onClose }: { user: User; onClose: () => void }) {
  const qc = useQueryClient();
  const [role, setRole] = useState<Role>(user.role);
  const [canAct, setCanAct] = useState(user.can_run_actions);
  const changed = role !== user.role || (role === 'Lab Assistant' && canAct !== user.can_run_actions);
  // Upcoming assignments are not in assigned_labs, so warn whenever a lab role is left.
  const losesLabs = role !== user.role && roleType(user.role) !== null;
  const mutation = useMutation({
    mutationFn: () => usersApi.update(user.id, role === 'Lab Assistant' ? { role, can_run_actions: canAct } : { role }),
    onSuccess: (res) => {
      invalidate(qc);
      const revoked = res.data.revoked_assignments as number;
      toast.success(revoked ? `Role changed; ${revoked} lab assignment(s) removed` : 'Saved');
      onClose();
    },
    onError: (e) => toast.error(apiError(e, 'Could not save')),
  });
  return (
    <Modal open onClose={onClose} title={`Role · ${user.username}`} size="sm">
      <div className="space-y-4">
        <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
          {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
        </select>
        {role === 'Lab Assistant' && (
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="mt-1" checked={canAct} onChange={(e) => setCanAct(e.target.checked)} />
            <span>Can run remote actions<span className="block text-xs text-slate-500">Message, lock, log off, restart, shut down and clear temporary files, on computers in their labs. Also needs “Remote actions” on in Settings.</span></span>
          </label>
        )}
        {losesLabs && (
          <p className="flex gap-2 text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 rounded-lg p-3">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> Their current{user.assigned_labs.length ? ` (${user.assigned_labs.join(', ')})` : ''} and upcoming lab assignments end today and they lose access to those labs immediately. Past assignments stay in the history.
          </p>
        )}
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className={cn('flex-1', losesLabs ? 'btn-danger' : 'btn-primary')} disabled={!changed || mutation.isPending} onClick={() => mutation.mutate()}>Save</button>
        </div>
      </div>
    </Modal>
  );
}

// ─── One person's labs ────────────────────────────────────────────────────────

function UserLabs({ user, labs, onClose }: { user: User; labs: Lab[]; onClose: () => void }) {
  const qc = useQueryClient();
  const rt = roleType(user.role);
  const [lab, setLab] = useState<number | ''>('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [removing, setRemoving] = useState<LabAssignment | null>(null);
  const { data: assignments = [], isLoading } = useQuery<LabAssignment[]>({
    queryKey: ['assignments', 'user', user.id],
    queryFn: () => privilegesApi.getAssignments({ user_id: user.id }),
  });
  const add = useMutation({
    mutationFn: () => privilegesApi.createAssignment({ lab: Number(lab), user: user.id, role_type: rt!, start_date: start || null, end_date: end || null }),
    onSuccess: () => { invalidate(qc); toast.success('Lab assigned'); setLab(''); setStart(''); setEnd(''); },
    onError: (e) => toast.error(apiError(e, 'Could not assign')),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => privilegesApi.deleteAssignment(id),
    onSuccess: () => { invalidate(qc); toast.success('Assignment removed'); setRemoving(null); },
    onError: (e) => toast.error(apiError(e, 'Could not remove')),
  });
  return (
    <Modal open onClose={onClose} title={`Labs · ${user.username}`} size="lg">
      <div className="space-y-4">
        {isLoading ? <p className="text-sm text-slate-500">Loading…</p> : !assignments.length ? <p className="text-sm text-slate-500">No lab assignments.</p> : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg">
            {assignments.map((a) => (
              <li key={a.id} className={cn('px-3 py-2 flex items-center gap-2 text-sm', !a.is_active && 'opacity-60')}>
                <span className="flex-1">{a.lab_name} <span className="text-xs text-slate-500">· {a.role_type} · {a.start_date ?? 'from start'} → {a.end_date ?? 'no end'}{a.is_active ? '' : ' · not active'}</span></span>
                <button className="btn-ghost !p-1.5 text-red-500" aria-label={`Remove ${a.lab_name}`} onClick={() => setRemoving(a)}><X className="w-4 h-4" /></button>
              </li>
            ))}
          </ul>
        )}
        {rt ? (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
            <div className="flex-1 min-w-40">
              <label className="label" htmlFor="ul-lab">Add lab</label>
              <select id="ul-lab" className="input" value={lab} onChange={(e) => setLab(e.target.value ? Number(e.target.value) : '')}>
                <option value="">Select…</option>
                {labs.map((l) => <option key={l.id} value={l.id}>{l.lab_name}</option>)}
              </select>
            </div>
            <div><label className="label" htmlFor="ul-start">From (optional)</label><input id="ul-start" type="date" className="input" value={start} min={localToday()} onChange={(e) => setStart(e.target.value)} /></div>
            <div><label className="label" htmlFor="ul-end">Until (optional)</label><input id="ul-end" type="date" className="input" value={end} min={start || localToday()} onChange={(e) => setEnd(e.target.value)} /></div>
            <button className="btn-primary" disabled={!lab || add.isPending}><Plus className="w-4 h-4" /> Assign</button>
          </form>
        ) : <p className="text-xs text-slate-500">Only Lab Incharge and Lab Assistant accounts are assigned to labs. Change the role first.</p>}
        {removing && (
          <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 p-3 text-sm space-y-2">
            <p>Remove {user.username} from {removing.lab_name}? The assignment is deleted from the history too.</p>
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn-secondary !py-1" onClick={() => setRemoving(null)}>Keep</button>
              <button type="button" className="btn-danger !py-1" disabled={revoke.isPending} onClick={() => revoke.mutate(removing.id)}>Remove</button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ─── Lab coverage ─────────────────────────────────────────────────────────────

function LabCoverage({ labs, focusLab }: { labs: Lab[]; focusLab: number | null }) {
  const qc = useQueryClient();
  const [assign, setAssign] = useState<{ lab: Lab; role: 'incharge' | 'assistant' } | null>(null);
  const [historyLab, setHistoryLab] = useState<Lab | null>(null);
  // Opened for one lab (?lab=N): show every lab with that one first, and let the box work normally.
  const [onlyGaps, setOnlyGaps] = useState(!focusLab);
  const sorted = [...labs].sort((a, b) => (a.id === focusLab ? -1 : b.id === focusLab ? 1 : a.lab_name.localeCompare(b.lab_name)));
  const shown = onlyGaps ? sorted.filter((l) => l.id === focusLab || !l.current_incharge || !l.current_assistant) : sorted;
  return (
    <section className="card overflow-hidden">
      <header className="px-4 py-3 flex items-center justify-between border-b border-slate-100 dark:border-slate-700/60">
        <h2 className="flex items-center gap-2.5 text-sm font-semibold"><IconTile icon={UserCog} tone="amber" size="sm" />Lab coverage</h2>
        <label className="text-xs text-slate-500 flex items-center gap-1.5"><input type="checkbox" checked={onlyGaps} onChange={(e) => setOnlyGaps(e.target.checked)} /> Only labs missing staff</label>
      </header>
      {!shown.length ? <p className="px-4 py-6 text-sm text-slate-500 text-center">Every lab has an incharge and an assistant.</p> : (
        <div>
          <div className="tbl-head md:grid-cols-[minmax(0,1fr)_220px_220px_90px]"><span>Lab</span><span>Incharge</span><span>Assistant</span><span /></div>
          {shown.map((l) => (
            <div key={l.id} className={cn('tbl-row md:grid-cols-[minmax(0,1fr)_220px_220px_90px] text-sm', l.id === focusLab && 'bg-amber-50 dark:bg-amber-900/20')}>
              <span className="font-semibold text-slate-800 dark:text-slate-100 truncate basis-full md:basis-auto">{l.lab_name}</span>
              {(['incharge', 'assistant'] as const).map((role) => {
                const current = role === 'incharge' ? l.current_incharge : l.current_assistant;
                const slot = l.staff?.[role] ?? { holders: current ? [{ ...current, upcoming: false }] : [], free: current ? 0 : 1 };
                const Icon = role === 'incharge' ? UserCog : Wrench;
                return (
                  <span key={role} className="flex flex-col gap-1 min-w-0">
                    {slot.holders.map((h) => (
                      <span key={h.assignment_id} className="flex items-center gap-2 min-w-0">
                        <span className="w-7 h-7 rounded-full bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center justify-center shrink-0">{h.username.charAt(0).toUpperCase()}</span>
                        <span className="truncate">{h.username}</span>
                        {h.upcoming && <span className="text-[11px] text-amber-600 shrink-0">from {h.start_date}</span>}
                      </span>
                    ))}
                    {slot.free > 0 && (
                      <button className="inline-flex items-center gap-1.5 self-start px-2.5 py-1 rounded-md border border-dashed border-slate-300 dark:border-slate-600 text-xs text-slate-600 dark:text-slate-300 hover:border-brand-400 hover:text-brand-600" onClick={() => setAssign({ lab: l, role })}>
                        <Icon className="w-3.5 h-3.5" /> Assign {role}
                      </button>
                    )}
                  </span>
                );
              })}
              <button className="text-xs font-medium text-brand-600 md:justify-self-end" onClick={() => setHistoryLab(l)}>History</button>
            </div>
          ))}
        </div>
      )}
      {assign && <AssignModal labId={assign.lab.id} labName={assign.lab.lab_name} role={assign.role} onClose={() => setAssign(null)} onDone={() => invalidate(qc)} />}
      {historyLab && <LabHistory lab={historyLab} onClose={() => setHistoryLab(null)} />}
    </section>
  );
}

function LabHistory({ lab, onClose }: { lab: Lab; onClose: () => void }) {
  const { data = [], isLoading } = useQuery<LabAssignment[]>({
    queryKey: ['assignments', 'lab', lab.id],
    queryFn: () => privilegesApi.getAssignments({ lab_id: lab.id }),
  });
  return (
    <Modal open onClose={onClose} title={`Assignment history · ${lab.lab_name}`} size="lg">
      {isLoading ? <p className="text-sm text-slate-500">Loading…</p> : !data.length ? <p className="text-sm text-slate-500">No assignments yet.</p> : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto text-sm">
          {data.map((a) => (
            <li key={a.id} className={cn('py-2 flex justify-between gap-2', !a.is_active && 'opacity-60')}>
              <span>{a.username} · {a.role_type}</span>
              <span className="text-xs text-slate-500">{a.start_date ?? formatDate(a.assigned_at)} → {a.end_date ?? 'no end'} · by {a.assigned_by_username ?? '—'}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function PeoplePage() {
  const me = useAuthStore((s) => s.user);
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const roleFilter = (params.get('role') as Role | null) ?? 'all';
  const focusLab = params.get('lab') ? Number(params.get('lab')) : null;
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<null | { kind: 'create' } | { kind: 'role' | 'labs' | 'delete'; user: User }>(null);
  const [confirmText, setConfirmText] = useState('');

  const { data: users = [], isLoading, isError, refetch } = useQuery<User[]>({ queryKey: ['people'], queryFn: () => usersApi.list().then((r) => r.data) });
  const { data: labs = [] } = useQuery<Lab[]>({ queryKey: ['labs'], queryFn: () => labsApi.list(), staleTime: 60_000 });
  const remove = useMutation({
    mutationFn: (id: number) => usersApi.delete(id),
    onSuccess: () => { invalidate(qc); toast.success('Account deleted'); setDialog(null); setConfirmText(''); },
    onError: (e) => toast.error(apiError(e, 'Could not delete')),
  });

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: users.length };
    for (const u of users) c[u.role] = (c[u.role] ?? 0) + 1;
    return c;
  }, [users]);
  const shown = users.filter((u) => (roleFilter === 'all' || u.role === roleFilter)
    && (!search || `${u.username} ${u.email}`.toLowerCase().includes(search.toLowerCase())));
  const setRole = (r: string) => setParams((p) => { const n = new URLSearchParams(p); if (r === 'all') n.delete('role'); else n.set('role', r); return n; }, { replace: true });

  return (
    <div className="space-y-5 animate-fade-in">
      <PageHeader icon={Users} tone="violet" title="People & access" description="Create accounts, set roles and decide who looks after which lab."
        actions={<button className="btn-primary" onClick={() => setDialog({ kind: 'create' })}><PlusCircle className="w-4 h-4" /> Create account</button>} />

      <LabCoverage labs={labs} focusLab={focusLab} />

      <div className="card p-3 space-y-2">
        <div className="flex flex-wrap gap-2 items-center">
          <div className="relative flex-1 min-w-44">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input className="input pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or email" aria-label="Search people" />
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'No Roles', 'Lab Assistant', 'Lab Incharge', 'Administrator'] as const).map((r) => (
            <button key={r} onClick={() => setRole(r)} aria-pressed={roleFilter === r}
              className={cn('px-2.5 py-1 rounded-full text-xs font-medium border',
                roleFilter === r ? 'bg-brand-600 text-white border-brand-600' : 'border-slate-200 dark:border-slate-700',
                r === 'No Roles' && counts['No Roles'] && roleFilter !== r && 'border-amber-400 text-amber-700 dark:text-amber-300')}>
              {r === 'all' ? 'Everyone' : roleLabel(r)} <span className="opacity-70">{counts[r] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="card overflow-hidden">
        {isError ? <ErrorState message="Could not load accounts." onRetry={refetch} />
          : isLoading ? <p className="p-8 text-center text-sm text-slate-500">Loading…</p>
            : !shown.length ? <EmptyState title="Nobody matches" />
              : (
                <div>
                  <div className={cn('tbl-head', USER_COLS)}><span>Person</span><span>Role</span><span>Labs</span><span className="text-right">Actions</span></div>
                  {shown.map((u) => (
                    <div key={u.id} className={cn('tbl-row', USER_COLS)}>
                      <div className="flex items-center gap-3 min-w-0 flex-1 basis-56 md:basis-auto">
                        <span className="w-9 h-9 rounded-full bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 text-sm font-bold flex items-center justify-center shrink-0">{u.username.charAt(0).toUpperCase()}</span>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold truncate">{u.username}{u.id === me?.id && <span className="ml-2 px-1.5 py-0.5 rounded bg-brand-50 dark:bg-brand-900/40 text-[10px] uppercase text-brand-600">you</span>}</p>
                          <p className="text-xs text-slate-500 truncate">{u.email} · joined {formatDate(u.date_joined)}</p>
                        </div>
                      </div>
                      <span className="flex flex-col items-start gap-1"><RoleBadge role={u.role} />{u.can_run_actions && <span className="text-[11px] text-slate-500">Can run actions</span>}</span>
                      <span className="flex flex-wrap gap-1 min-w-0">
                        {u.assigned_labs.length ? u.assigned_labs.slice(0, 3).map((l) => (
                          <span key={l} className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[140px]">{l}</span>
                        )) : <span className="text-xs text-slate-400">{roleType(u.role) ? 'No labs yet' : '—'}</span>}
                        {u.assigned_labs.length > 3 && <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-500" title={u.assigned_labs.join(', ')}>+{u.assigned_labs.length - 3}</span>}
                      </span>
                      <span className="flex justify-end gap-1 ml-auto md:ml-0">
                        <button className="btn-ghost !py-1 !px-2 text-xs" disabled={u.id === me?.id} onClick={() => setDialog({ kind: 'role', user: u })}><Shield className="w-3.5 h-3.5" /> Role</button>
                        <button className={cn('btn-ghost !py-1 !px-2 text-xs', !roleType(u.role) && 'invisible')} onClick={() => setDialog({ kind: 'labs', user: u })}><UserCog className="w-3.5 h-3.5" /> Labs</button>
                        <button className={cn('btn-ghost !p-1.5 text-red-500', u.id === me?.id && 'invisible')} aria-label={`Delete ${u.username}`} onClick={() => setDialog({ kind: 'delete', user: u })}><Trash2 className="w-3.5 h-3.5" /></button>
                      </span>
                    </div>
                  ))}
                </div>
              )}
      </div>

      {dialog?.kind === 'create' && <CreateAccount labs={labs} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'role' && <ChangeRole user={dialog.user} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'labs' && <UserLabs user={dialog.user} labs={labs} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'delete' && (
        <Modal open onClose={() => { setDialog(null); setConfirmText(''); }} title={`Delete ${dialog.user.username}?`} size="sm">
          <div className="space-y-3">
            <p className="text-sm text-red-700 dark:text-red-300">This permanently deletes the account and every fault report and resource request it filed. To keep their history, change the role to “Waiting for access” instead.</p>
            <input className="input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder={`Type ${dialog.user.username}`} aria-label="Confirm username" />
            <div className="flex gap-2">
              <button className="btn-secondary flex-1" onClick={() => { setDialog(null); setConfirmText(''); }}>Cancel</button>
              <button className="btn-danger flex-1" disabled={confirmText !== dialog.user.username || remove.isPending} onClick={() => remove.mutate(dialog.user.id)}>Delete</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
