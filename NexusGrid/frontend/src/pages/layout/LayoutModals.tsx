import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Loader2, Plus, Trash2, UserCog, Wrench, X, Zap } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '@/components/common/Modal';
import { apiError, layoutApi, privilegesApi, usersApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { LayoutAssignment, LayoutTreeNode, User } from '@/types';
import { CHILD_TYPE, DEVICE_TYPES, TYPE_LABEL, iconFor, tileSize } from './itemMeta';

// ─── Add one item ─────────────────────────────────────────────────────────────

export function AddItemModal({ open, onClose, types, onAdd }: {
  open: boolean;
  onClose: () => void;
  types: string[];
  onAdd: (name: string, itemType: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = type || types[0] || '';
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !chosen) return;
    setBusy(true);
    try {
      await onAdd(name.trim(), chosen);
      setName('');
      onClose();
    } catch {
      /* the caller already showed the server's reason; keep the dialog open to correct it */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={types.length === 1 ? `Add ${TYPE_LABEL[types[0]] ?? types[0]}` : 'Add item'} size="sm">
      <form onSubmit={submit} className="space-y-4">
        {types.length > 1 && (
          <div>
            <label className="label" htmlFor="add-type">Type</label>
            <select id="add-type" className="input" value={chosen} onChange={(e) => setType(e.target.value)}>
              {types.map((t) => <option key={t} value={t}>{TYPE_LABEL[t] ?? t}</option>)}
            </select>
          </div>
        )}
        <div>
          <label className="label" htmlFor="add-name">Name</label>
          <input id="add-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={100}
            placeholder={chosen && DEVICE_TYPES.includes(chosen) ? 'Host name, e.g. LAB101-PC07' : 'e.g. Block A, Floor 2, Lab 101'} />
          {chosen && DEVICE_TYPES.includes(chosen) && (
            <p className="text-[11px] text-slate-500 mt-1">Use the machine's host name so monitoring links up automatically.</p>
          )}
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={busy || !name.trim()}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Add'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Rename (staged) ──────────────────────────────────────────────────────────

export function RenameModal({ current, onClose, onRename }: {
  current: { id: number; name: string } | null;
  onClose: () => void;
  onRename: (id: number, name: string) => void;
}) {
  // Mounted per item (keyed by id), so the field starts with that item's name.
  const [name, setName] = useState(current?.name ?? '');
  if (!current) return null;
  return (
    <Modal open onClose={onClose} title="Rename" size="sm">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onRename(current.id, name.trim()); onClose(); } }}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={100} aria-label="New name" />
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={!name.trim()}>Rename</button>
        </div>
        <p className="text-[11px] text-slate-500">Changes apply when you press Save.</p>
      </form>
    </Modal>
  );
}

// ─── Paste ────────────────────────────────────────────────────────────────────

export interface Clipboard {
  levelType: string;
  items: { name: string; item_type: string; x: number; y: number }[];
}

const CLIP_KEY = 'nexusgrid-layout-clipboard';
export const readClipboard = (): Clipboard | null => {
  try { return JSON.parse(sessionStorage.getItem(CLIP_KEY) || 'null'); } catch { return null; }
};
export const writeClipboard = (c: Clipboard) => sessionStorage.setItem(CLIP_KEY, JSON.stringify(c));

export function PasteModal({ clip, open, onClose, onPaste }: {
  clip: Clipboard | null;
  open: boolean;
  onClose: () => void;
  onPaste: (nodes: LayoutTreeNode[]) => Promise<void>;
}) {
  const [prefix, setPrefix] = useState('');
  const [busy, setBusy] = useState(false);
  if (!clip) return null;
  // Joined as typed ("LAB2-" + "PC01"): a space would make an invalid host name.
  const named = (n: string) => `${prefix.trim()}${n}`;
  const submit = async () => {
    setBusy(true);
    try {
      await onPaste(clip.items.map((i) => ({ name: named(i.name).slice(0, 100), item_type: i.item_type, position_x: i.x, position_y: i.y })));
      setPrefix('');
      onClose();
    } catch {
      /* reason shown by the caller */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Paste ${clip.items.length} item(s)`}>
      <div className="space-y-4">
        <ul className="max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-lg p-2 text-sm space-y-0.5">
          {clip.items.map((i, idx) => {
            const Icon = iconFor(i.item_type);
            return <li key={idx} className="flex items-center gap-2"><Icon className="w-3.5 h-3.5 text-slate-400" />{named(i.name)}</li>;
          })}
        </ul>
        <div>
          <label className="label" htmlFor="paste-prefix">Name prefix (optional; names must be unique host names for machines)</label>
          <input id="paste-prefix" className="input" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="e.g. LAB2-" />
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-primary flex-1" onClick={submit} disabled={busy}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Paste'}</button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Quick build ──────────────────────────────────────────────────────────────

let uid = 0;
interface QNode { key: string; name: string; item_type: string; children: QNode[] }
const qnode = (item_type: string, name = ''): QNode => ({ key: `q${++uid}`, name, item_type, children: [] });

/** "PC07" ×3 → PC07, PC08, PC09 (keeps zero padding); no trailing number → name-01, name-02… */
export function sequenceNames(first: string, count: number): string[] {
  const m = first.trim().match(/^(.*?)(\d+)$/);
  if (m) {
    const start = parseInt(m[2], 10);
    return Array.from({ length: count }, (_, i) => `${m[1]}${String(start + i).padStart(m[2].length, '0')}`);
  }
  const base = first.trim() || 'Device';
  const pad = Math.max(2, String(count).length);
  return Array.from({ length: count }, (_, i) => `${base}-${String(i + 1).padStart(pad, '0')}`);
}

const mapTree = (nodes: QNode[], key: string, f: (n: QNode) => QNode): QNode[] =>
  nodes.map((n) => (n.key === key ? f(n) : { ...n, children: mapTree(n.children, key, f) }));
const dropTree = (nodes: QNode[], key: string): QNode[] =>
  nodes.filter((n) => n.key !== key).map((n) => ({ ...n, children: dropTree(n.children, key) }));
const countTree = (nodes: QNode[]): number => nodes.reduce((a, n) => a + 1 + countTree(n.children), 0);
const allNamed = (nodes: QNode[]): boolean => nodes.every((n) => n.name.trim() && allNamed(n.children));

function QRow({ node, depth, update, remove, addChildren, canNest }: {
  node: QNode; depth: number; canNest: boolean;
  update: (key: string, name: string) => void;
  remove: (key: string) => void;
  addChildren: (key: string, type: string, names: string[]) => void;
}) {
  const [bulk, setBulk] = useState(false);
  const [count, setCount] = useState(10);
  const [first, setFirst] = useState('');
  const childTypes = canNest ? CHILD_TYPE[node.item_type] ?? [] : [];
  const [childType, setChildType] = useState(childTypes[0] ?? '');
  const Icon = iconFor(node.item_type);
  const suggested = `${node.name.trim().replace(/\s+/g, '-') || TYPE_LABEL[childType] || 'Item'}-01`;
  return (
    <div style={{ marginLeft: depth * 16 }}>
      <div className="flex items-center gap-1.5 py-1">
        <Icon className="w-4 h-4 text-slate-400 shrink-0" />
        <input className={cn('input !py-1 text-sm', !node.name.trim() && 'border-red-300')} value={node.name}
          onChange={(e) => update(node.key, e.target.value)} placeholder={`${TYPE_LABEL[node.item_type]} name`} maxLength={100} />
        {childTypes.length > 0 && (
          <>
            {childTypes.length > 1 && (
              <select className="input !w-28 !py-1 text-xs" value={childType} onChange={(e) => setChildType(e.target.value)} aria-label="Child type">
                {childTypes.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
            )}
            <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => addChildren(node.key, childType, [''])} title={`Add ${TYPE_LABEL[childType]}`}>
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button type="button" className={cn('btn-ghost !px-2 !py-1 text-xs', bulk && 'bg-brand-50 dark:bg-brand-900/30')} onClick={() => setBulk((v) => !v)} title="Add several">
              <Hash className="w-3.5 h-3.5" />
            </button>
          </>
        )}
        <button type="button" className="btn-ghost !px-2 !py-1 text-red-500" onClick={() => remove(node.key)} aria-label="Remove"><X className="w-3.5 h-3.5" /></button>
      </div>
      {bulk && (
        <div className="flex flex-wrap items-center gap-2 ml-6 mb-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs">
          <span>Add</span>
          <input type="number" min={1} max={500} className="input !w-20 !py-1 text-xs" value={count}
            onChange={(e) => setCount(Math.min(500, Math.max(1, Number(e.target.value) || 1)))} aria-label="How many" />
          <span>{TYPE_LABEL[childType]}(s) starting at</span>
          <input className="input !w-40 !py-1 text-xs" value={first} onChange={(e) => setFirst(e.target.value)} placeholder={suggested} aria-label="First name" />
          <button type="button" className="btn-primary !py-1 !px-2 text-xs"
            onClick={() => { addChildren(node.key, childType, sequenceNames(first || suggested, count)); setBulk(false); setFirst(''); }}>
            Add {count}
          </button>
          <span className="text-slate-500 w-full">{sequenceNames(first || suggested, Math.min(count, 3)).join(', ')}{count > 3 ? ' …' : ''}</span>
        </div>
      )}
      {node.children.map((c) => (
        <QRow key={c.key} node={c} depth={depth + 1} update={update} remove={remove} addChildren={addChildren} canNest={canNest} />
      ))}
    </div>
  );
}

export function QuickBuildModal({ open, onClose, levelType, canNest, onBuild }: {
  open: boolean;
  onClose: () => void;
  /** 'root' | 'building' | 'floor' | 'room' */
  levelType: string;
  /** Admins can build whole subtrees; assistants add devices to a room. */
  canNest: boolean;
  onBuild: (nodes: LayoutTreeNode[]) => Promise<void>;
}) {
  const topTypes = CHILD_TYPE[levelType] ?? [];
  const [topType, setTopType] = useState(topTypes[0] ?? '');
  const [nodes, setNodes] = useState<QNode[]>([]);
  const [perRow, setPerRow] = useState(6);
  const [busy, setBusy] = useState(false);
  const total = countTree(nodes);

  const toTree = (list: QNode[], parentType: string): LayoutTreeNode[] =>
    list.map((n, i) => {
      const row = parentType === 'room' ? Math.floor(i / perRow) : 0;
      const col = parentType === 'room' ? i % perRow : i;
      const t = tileSize(n.item_type);
      const step = { x: t.stepX, y: t.stepY };
      return {
        name: n.name.trim(), item_type: n.item_type,
        position_x: col * step.x, position_y: row * step.y,
        children: toTree(n.children, n.item_type),
      };
    });

  const build = async () => {
    setBusy(true);
    try {
      await onBuild(toTree(nodes, levelType));
      setNodes([]);
      onClose();
    } catch {
      /* reason shown by the caller */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={() => { if (!busy) onClose(); }} title="Quick build" size="xl">
      <div className="space-y-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-2 max-h-[50vh] overflow-y-auto min-h-[8rem]">
          {nodes.length === 0 ? <p className="text-sm text-slate-500 text-center py-8">Add the first {TYPE_LABEL[topType]?.toLowerCase()} below.</p>
            : nodes.map((n) => (
              <QRow key={n.key} node={n} depth={0} canNest={canNest}
                update={(k, name) => setNodes((t) => mapTree(t, k, (x) => ({ ...x, name })))}
                remove={(k) => setNodes((t) => dropTree(t, k))}
                addChildren={(k, type, names) => setNodes((t) => mapTree(t, k, (x) => ({ ...x, children: [...x.children, ...names.map((nm) => qnode(type, nm))] })))}
              />
            ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {topTypes.length > 1 && (
            <select className="input !w-36" value={topType} onChange={(e) => setTopType(e.target.value)} aria-label="Type to add">
              {topTypes.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          )}
          <button type="button" className="btn-secondary" onClick={() => setNodes((t) => [...t, qnode(topType)])}><Plus className="w-4 h-4" /> {TYPE_LABEL[topType]}</button>
          <QuickBulkTop type={topType} onAdd={(names) => setNodes((t) => [...t, ...names.map((nm) => qnode(topType, nm))])} />
          <label className="ml-auto text-xs text-slate-500 flex items-center gap-1">
            Devices per row
            <input type="number" min={2} max={20} className="input !w-16 !py-1 text-xs" value={perRow} onChange={(e) => setPerRow(Math.min(20, Math.max(2, Number(e.target.value) || 6)))} />
          </label>
        </div>
        <div className="flex gap-2 pt-1">
          <button className="btn-secondary flex-1" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-primary flex-1" onClick={build} disabled={busy || !total || !allNamed(nodes)}>
            {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> Creating {total}…</> : <><Zap className="w-4 h-4" /> Create {total || ''}</>}
          </button>
        </div>
        <p className="text-[11px] text-slate-500">Everything is created in one step: if one item is rejected, nothing is created.</p>
      </div>
    </Modal>
  );
}

function QuickBulkTop({ type, onAdd }: { type: string; onAdd: (names: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(10);
  const [first, setFirst] = useState('');
  if (!open) return <button type="button" className="btn-ghost" onClick={() => setOpen(true)}><Hash className="w-4 h-4" /> Several</button>;
  const placeholder = `${TYPE_LABEL[type] ?? 'Item'}-01`;
  return (
    <span className="flex items-center gap-1 text-xs">
      <input type="number" min={1} max={500} className="input !w-16 !py-1 text-xs" value={count} onChange={(e) => setCount(Math.min(500, Math.max(1, Number(e.target.value) || 1)))} aria-label="How many" />
      <input className="input !w-32 !py-1 text-xs" value={first} onChange={(e) => setFirst(e.target.value)} placeholder={placeholder} aria-label="First name" />
      <button type="button" className="btn-primary !py-1 !px-2 text-xs" onClick={() => { onAdd(sequenceNames(first || placeholder, count)); setOpen(false); }}>Add</button>
    </span>
  );
}

// ─── Lab staff (admin, room level) ────────────────────────────────────────────

/** Today as YYYY-MM-DD in local time (date inputs and assignment dates use local days). */
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

export function LabStaff({ labId, labName, assignments }: { labId: number; labName: string; assignments: LayoutAssignment[] }) {
  const qc = useQueryClient();
  const [assigning, setAssigning] = useState<'incharge' | 'assistant' | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['layout-view'] });
    qc.invalidateQueries({ queryKey: ['people'] });
  };
  const revoke = useMutation({
    mutationFn: (id: number) => privilegesApi.deleteAssignment(id),
    onSuccess: () => { toast.success('Assignment removed'); refresh(); },
    onError: (e) => toast.error(apiError(e, 'Could not remove the assignment')),
  });
  const slot = (role: 'incharge' | 'assistant', label: string, Icon: React.ElementType) => {
    const current = assignments.filter((a) => a.role_type === role);
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-slate-500 flex items-center gap-1.5"><Icon className="w-3.5 h-3.5" />{label}</span>
        {current.map((a) => (
          <span key={a.id} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full border border-slate-200 dark:border-slate-700 text-xs">
            {a.username}
            {a.start_date && a.start_date > todayISO() && <span className="text-amber-600"> · from {a.start_date}</span>}
            {a.end_date && <span className="text-slate-400"> · until {a.end_date}</span>}
            <button type="button" aria-label={`Remove ${a.username}`} className="p-0.5 rounded-full hover:bg-red-50 dark:hover:bg-red-900/30 text-slate-400 hover:text-red-500"
              onClick={() => revoke.mutate(a.id)}><X className="w-3 h-3" /></button>
          </span>
        ))}
        {current.length === 0 && <span className="text-xs text-red-600 dark:text-red-400">None</span>}
        <button type="button" className="btn-ghost !py-0.5 !px-2 text-xs" onClick={() => setAssigning(role)}><Plus className="w-3 h-3" /> Assign</button>
      </div>
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-x-10 gap-y-2">
      {slot('incharge', 'Incharge', UserCog)}
      {slot('assistant', 'Assistant', Wrench)}
      {assigning && <AssignModal labId={labId} labName={labName} role={assigning} onClose={() => setAssigning(null)} onDone={refresh} />}
    </div>
  );
}

export function AssignModal({ labId, labName, role, onClose, onDone }: {
  labId: number; labName: string; role: 'incharge' | 'assistant'; onClose: () => void; onDone: () => void;
}) {
  const roleName = role === 'incharge' ? 'Lab Incharge' : 'Lab Assistant';
  const [userId, setUserId] = useState<number | ''>('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const { data: users = [], isLoading } = useQuery<User[]>({
    queryKey: ['people', 'role', roleName],
    queryFn: () => usersApi.list({ role: roleName }).then((r) => r.data),
  });
  const mutation = useMutation({
    mutationFn: () => privilegesApi.createAssignment({ lab: labId, user: Number(userId), role_type: role, start_date: start || null, end_date: end || null }),
    onSuccess: () => { toast.success(`${roleName} assigned to ${labName}`); onDone(); onClose(); },
    onError: (e) => toast.error(apiError(e, 'Could not assign')),
  });
  return (
    <Modal open onClose={onClose} title={`Assign ${roleName} · ${labName}`} size="sm">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
        <div>
          <label className="label" htmlFor="assign-user">{roleName}</label>
          <select id="assign-user" className="input" value={userId} onChange={(e) => setUserId(e.target.value ? Number(e.target.value) : '')} disabled={isLoading}>
            <option value="">{isLoading ? 'Loading…' : users.length ? 'Select…' : `No ${roleName} accounts yet`}</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.username}{u.assigned_labs.length ? ` (${u.assigned_labs.length} lab${u.assigned_labs.length > 1 ? 's' : ''})` : ''}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="assign-start">From (optional)</label><input id="assign-start" type="date" className="input" value={start} min={todayISO()} onChange={(e) => setStart(e.target.value)} /></div>
          <div><label className="label" htmlFor="assign-end">Until (optional)</label><input id="assign-end" type="date" className="input" value={end} min={start || todayISO()} onChange={(e) => setEnd(e.target.value)} /></div>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary flex-1" disabled={!userId || mutation.isPending}>{mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Assign'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DeleteConfirm({ ids, names, onClose, onConfirm }: { ids: number[]; names: string[]; onClose: () => void; onConfirm: () => void }) {
  const { data: impact, isLoading, isError } = useQuery({
    queryKey: ['layout-delete-impact', ids],
    queryFn: () => layoutApi.deleteImpact(ids),
    enabled: ids.length > 0,
  });
  if (!ids.length) return null;
  const lost = impact ? ([
    [impact.labs, 'lab'], [impact.devices, 'machine'], [impact.faults, 'fault report'],
    [impact.requests, 'resource request'], [impact.assignments, 'staff assignment'], [impact.maintenance_plans, 'maintenance plan'],
  ] as [number, string][]).filter(([n]) => n > 0) : [];
  return (
    <Modal open onClose={onClose} title={`Delete ${ids.length} item(s)?`} size="sm">
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {names.slice(0, 5).join(', ')}{names.length > 5 ? ` and ${names.length - 5} more` : ''} will be removed when you press Save,
          together with everything inside them and their monitoring history.
        </p>
        {isLoading ? (
          <p className="text-xs text-slate-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking what this removes…</p>
        ) : isError ? (
          <p className="text-xs text-amber-600">Could not check what this removes.</p>
        ) : impact && !impact.allowed ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">{impact.detail ?? 'You cannot delete these items.'}</p>
        ) : lost.length > 0 ? (
          <div role="alert" className="text-sm rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 p-3 text-red-700 dark:text-red-300">
            This also permanently deletes {lost.map(([n, label]) => `${n} ${label}${n === 1 ? '' : 's'}`).join(', ')}.
          </div>
        ) : null}
        <div className="flex gap-2">
          <button className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button className="btn-danger flex-1" disabled={isLoading || (!!impact && !impact.allowed)}
            onClick={() => { onConfirm(); onClose(); }}><Trash2 className="w-4 h-4" /> Delete</button>
        </div>
      </div>
    </Modal>
  );
}
