/**
 * System Layout.
 *
 * One request per level (GET layout/view/) returns the node, its breadcrumb
 * (starting at the user's own lab for lab staff), its children with status,
 * and what the user may do here. Edits are staged locally (move, rename,
 * delete, with undo/redo) and saved in one atomic request.
 */
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight, ClipboardPaste, Layers3, Copy, Download, Grid3x3, Home, LayoutGrid, Loader2, Network, Pencil, Plus,
  Redo2, Search, Trash2, Undo2, X, Zap,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, layoutApi } from '@/lib/api';
import { useAbilities } from '@/lib/access';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import EmptyState from '@/components/common/EmptyState';
import ErrorState from '@/components/common/ErrorState';
import type { LayoutChild, LayoutTreeNode, LayoutView } from '@/types';
import { CONTAINER_TYPES, STATE_STYLE, TYPE_LABEL, byPlacement, deviceState, iconFor, snap, tileSize, type DeviceState } from './itemMeta';
import BuildingSection from './BuildingSection';
import FloorPlan from './FloorPlan';
import Skyline from './Skyline';
import { plural } from './Tiles';
import { IconTile } from '@/components/common/PageHeader';
import { HealthBar, Ring } from '@/components/common/viz';
import PlanCanvas, { autoPlace, type PlanItem } from './PlanCanvas';
import {
  AddItemModal, DeleteConfirm, LabStaff, PasteModal, QuickBuildModal, RenameModal, readClipboard, writeClipboard,
  type Clipboard,
} from './LayoutModals';

interface Staged {
  pos: Record<number, { x: number; y: number }>;
  names: Record<number, string>;
  deletes: number[];
}
interface History { staged: Staged; undo: Staged[]; redo: Staged[] }
type HistoryAction = { type: 'commit'; next: (s: Staged) => Staged } | { type: 'undo' } | { type: 'redo' } | { type: 'reset' };
const FRESH: History = { staged: { pos: {}, names: {}, deletes: [] }, undo: [], redo: [] };

/** Staged edits with undo/redo. Pure, so StrictMode double-invocation is harmless. */
function historyReducer(h: History, a: HistoryAction): History {
  switch (a.type) {
    case 'commit': return { staged: a.next(h.staged), undo: [...h.undo.slice(-99), h.staged], redo: [] };
    case 'undo': return h.undo.length ? { staged: h.undo[h.undo.length - 1], undo: h.undo.slice(0, -1), redo: [...h.redo, h.staged] } : h;
    case 'redo': return h.redo.length ? { staged: h.redo[h.redo.length - 1], redo: h.redo.slice(0, -1), undo: [...h.undo, h.staged] } : h;
    case 'reset': return FRESH;
  }
}

const isDirty = (s: Staged) => Object.keys(s.pos).length > 0 || Object.keys(s.names).length > 0 || s.deletes.length > 0;

type ViewMode = 'plan' | 'grid' | 'map';
const VIEW_KEY = 'nexusgrid-layout-view';
const initialViewMode = (): ViewMode => {
  const saved = localStorage.getItem(VIEW_KEY);
  if (saved === 'plan' || saved === 'grid') return saved;
  return window.innerWidth < 768 ? 'grid' : 'plan';
};

// ─── Grid view (phones, and a quick scan of a big lab) ───────────────────────

function GridView({ items, edit, selected, onToggle, onOpen }: {
  items: PlanItem[]; edit: boolean; selected: Set<number>;
  onToggle: (id: number) => void; onOpen: (c: LayoutChild) => void;
}) {
  return (
    <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2">
      {items.map(({ child, name }) => {
        const Icon = iconFor(child.item_type);
        const state = CONTAINER_TYPES.has(child.item_type) ? null : STATE_STYLE[deviceState(child)];
        return (
          <li key={child.id}>
            <button
              type="button"
              onClick={() => (edit ? onToggle(child.id) : onOpen(child))}
              className={cn(
                'w-full text-left card p-3.5 border-2 hover:-translate-y-0.5 hover:shadow-lg transition-all',
                state ? state.ring : '',
                selected.has(child.id) && 'ring-2 ring-brand-500',
              )}
            >
              <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                <Icon className="w-4 h-4" />{TYPE_LABEL[child.item_type] ?? child.item_type}
                {state && <span className={cn('ml-auto w-2.5 h-2.5 rounded-full', state.dot)} title={state.label} />}
              </span>
              <span className="block mt-1 text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{name}</span>
              {CONTAINER_TYPES.has(child.item_type) && child.stats && (
                <span className="block mt-2 space-y-1.5">
                  <HealthBar stats={child.stats} />
                  <span className="block text-[11px] text-slate-500">{plural(child.stats.devices, 'machine')}{child.stats.faults ? ` · ${child.stats.faults} faults` : ''}</span>
                </span>
              )}
              {state && <span className="text-[11px] text-slate-500">{state.label}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

/** Each level is its own component instance, so staged edits never leak between levels. */
export default function LayoutPage() {
  const { id } = useParams<{ id?: string }>();
  return <LayoutLevel key={id ?? 'root'} parentId={id ? Number(id) : null} />;
}

function LayoutLevel({ parentId }: { parentId: number | null }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { isAdmin } = useAbilities();
  const myLabs = useAuthStore((s) => s.labs);

  const [edit, setEdit] = useState(false);
  const [history, dispatch] = useReducer(historyReducer, FRESH);
  const { staged, undo, redo } = history;
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [viewMode, setViewMode] = useState<ViewMode>(() => (initialViewMode() === 'grid' ? 'grid' : 'map'));
  const [showNetwork, setShowNetwork] = useState(false);
  const [filter, setFilter] = useState('');
  const [fitKey, setFitKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState<null | 'add' | 'quick' | 'paste' | 'rename' | 'delete'>(null);
  const [clip, setClip] = useState<Clipboard | null>(readClipboard);

  // Lab staff with one lab go straight into it; nothing above their labs is shown.
  useEffect(() => {
    if (parentId == null && !isAdmin && myLabs.length === 1) navigate(`/app/layout/${myLabs[0].room_id}`, { replace: true });
  }, [parentId, isAdmin, myLabs, navigate]);

  const { data, isLoading, isError, error, refetch } = useQuery<LayoutView>({
    queryKey: ['layout-view', parentId],
    queryFn: () => layoutApi.view(parentId),
    refetchInterval: edit ? false : 60_000,
    refetchOnWindowFocus: !edit,
    retry: (count, err) => (err as { response?: { status?: number } })?.response?.status !== 404 && count < 1,
  });

  const hasUnsaved = edit && isDirty(staged);
  useEffect(() => {
    if (!hasUnsaved) return;
    const question = 'You have unsaved layout changes. Leave and lose them?';
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    // In-app links (sidebar, header, notifications) never fire beforeunload: ask before following them.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.origin !== window.location.origin) return;
      if (a.pathname === window.location.pathname && a.search === window.location.search) return;
      if (!window.confirm(question)) { e.preventDefault(); e.stopPropagation(); }
    };
    // Back/Forward: a guard entry is pushed; leaving it asks first and restores it on "Cancel".
    window.history.pushState({ ...window.history.state, layoutGuard: true }, '');
    const onPop = () => {
      if (window.confirm(question)) { window.removeEventListener('popstate', onPop); window.history.back(); }
      else window.history.pushState({ ...window.history.state, layoutGuard: true }, '');
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPop);
      // Drop our guard entry when the changes are saved or discarded (not when leaving via a link).
      if (window.history.state?.layoutGuard) window.history.back();
    };
  }, [hasUnsaved]);

  const children = useMemo(() => data?.children ?? [], [data]);
  const placed = useMemo(() => autoPlace(children), [children]);
  const levelType = data?.node?.item_type ?? 'root';
  const deleted = useMemo(() => new Set(staged.deletes), [staged.deletes]);

  const items: PlanItem[] = useMemo(() => children
    .filter((c) => !deleted.has(c.id))
    .map((c) => ({
      child: c,
      x: staged.pos[c.id]?.x ?? placed.get(c.id)!.x,
      y: staged.pos[c.id]?.y ?? placed.get(c.id)!.y,
      name: staged.names[c.id] ?? c.name,
    })), [children, deleted, staged, placed]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
  }, [items, filter]);

  const counts = useMemo(() => {
    const c: Partial<Record<DeviceState, number>> = {};
    for (const it of items) if (!CONTAINER_TYPES.has(it.child.item_type)) {
      const s = deviceState(it.child);
      c[s] = (c[s] ?? 0) + 1;
    }
    return c;
  }, [items]);
  const hasHubs = children.some((c) => c.hub);

  // ── Staging with undo/redo ──────────────────────────────────────────────
  const commit = useCallback((next: (s: Staged) => Staged) => dispatch({ type: 'commit', next }), []);
  const doUndo = useCallback(() => dispatch({ type: 'undo' }), []);
  const doRedo = useCallback(() => dispatch({ type: 'redo' }), []);

  const onMove = useCallback((ids: number[], dx: number, dy: number) => {
    commit((s) => {
      const pos = { ...s.pos };
      for (const itemId of ids) {
        const base = s.pos[itemId] ?? placed.get(itemId);
        if (base) pos[itemId] = { x: Math.max(0, snap(base.x + dx)), y: Math.max(0, snap(base.y + dy)) };
      }
      return { ...s, pos };
    });
  }, [commit, placed]);

  const onSelect = useCallback((itemId: number | null, additive: boolean) => {
    setSelected((cur) => {
      if (itemId == null) return new Set();
      if (!additive) return new Set([itemId]);
      const next = new Set(cur);
      if (next.has(itemId)) next.delete(itemId); else next.add(itemId);
      return next;
    });
  }, []);

  const onOpen = useCallback((c: LayoutChild) => {
    navigate(CONTAINER_TYPES.has(c.item_type) ? `/app/layout/${c.id}` : `/app/system/${c.id}`);
  }, [navigate]);

  /** Stage a compact grid (sorted by name) — for levels whose saved positions sprawl. */
  const arrange = () => {
    if (!items.length) return;
    const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const { stepX, stepY } = tileSize(sorted[0].child.item_type);
    const cols = Math.max(4, Math.ceil(Math.sqrt(sorted.length * 1.6)));
    commit((s) => {
      const pos = { ...s.pos };
      sorted.forEach((it, i) => { pos[it.child.id] = { x: (i % cols) * stepX, y: Math.floor(i / cols) * stepY }; });
      return { ...s, pos };
    });
    setFitKey((k) => k + 1);
  };

  const stageDelete = () => {
    const ids = [...selected];
    commit((s) => ({ ...s, deletes: [...new Set([...s.deletes, ...ids])] }));
    setSelected(new Set());
  };

  useEffect(() => {
    if (!edit) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable || modal) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); }
      else if ((k === 'delete' || k === 'backspace') && selected.size) { e.preventDefault(); setModal('delete'); }
      else if (k === 'escape') setSelected(new Set());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [edit, selected, modal, doUndo, doRedo]);

  // ── Server actions ──────────────────────────────────────────────────────
  const reload = () => qc.invalidateQueries({ queryKey: ['layout-view'] });

  const save = async () => {
    const updates = items
      .filter((it) => it.x !== it.child.x || it.y !== it.child.y || staged.names[it.child.id])
      .map((it) => ({
        id: it.child.id, position_x: it.x, position_y: it.y,
        ...(staged.names[it.child.id] ? { name: staged.names[it.child.id] } : {}),
      }));
    if (!updates.length && !staged.deletes.length) { setEdit(false); return; }
    setSaving(true);
    try {
      await layoutApi.bulkSave(updates, staged.deletes);
      toast.success('Layout saved');
      dispatch({ type: 'reset' }); setEdit(false); setSelected(new Set());
      await reload();
      qc.invalidateQueries({ queryKey: ['systems-list'] });
    } catch (e) {
      toast.error(apiError(e, 'Could not save the layout. Nothing was changed.'));
    } finally {
      setSaving(false);
    }
  };

  const discard = () => { dispatch({ type: 'reset' }); setSelected(new Set()); setEdit(false); };

  const nextFreeSpot = () => {
    const sample = children[0]?.item_type ?? (data?.can.child_types[0] || 'computer');
    const { stepX } = tileSize(sample);
    const maxX = items.reduce((m, i) => Math.max(m, i.x), -stepX);
    return { x: snap(maxX + stepX), y: 0 };
  };

  const addOne = async (name: string, itemType: string) => {
    const spot = nextFreeSpot();
    try {
      await layoutApi.createItem({ name, item_type: itemType, parent: parentId, position_x: spot.x, position_y: spot.y });
      toast.success(`${TYPE_LABEL[itemType] ?? 'Item'} added`);
      reload();
    } catch (e) {
      toast.error(apiError(e, 'Could not add the item'));
      throw e;
    }
  };

  const createTree = async (nodes: LayoutTreeNode[], offsetX = 0) => {
    try {
      const res = await layoutApi.bulkCreate(parentId, nodes.map((n) => ({ ...n, position_x: (n.position_x ?? 0) + offsetX })));
      toast.success(`Created ${res.created} item(s)`);
      reload();
      qc.invalidateQueries({ queryKey: ['systems-list'] });
    } catch (e) {
      toast.error(apiError(e, 'Nothing was created'));
      throw e;
    }
  };

  const copy = () => {
    const source = selected.size ? items.filter((i) => selected.has(i.child.id)) : items;
    if (!source.length) return;
    const minX = Math.min(...source.map((i) => i.x));
    const minY = Math.min(...source.map((i) => i.y));
    const next: Clipboard = {
      levelType,
      items: source.map((i) => ({ name: i.name, item_type: i.child.item_type, x: i.x - minX, y: i.y - minY })),
    };
    writeClipboard(next);
    setClip(next);
    toast.success(`Copied ${source.length} item(s)`);
  };

  const downloadQrSheet = async () => {
    const devices = items.filter((i) => i.child.code);
    if (!devices.length) { toast.error('No machines here yet.'); return; }
    try {
      // QR + PDF libraries load only when someone prints.
      const [{ default: QRCode }, { downloadQrPrintSheet }] = await Promise.all([import('qrcode'), import('@/lib/qrPrint')]);
      const roomName = data?.lab?.name ?? data?.node?.name ?? 'Lab';
      const entries = await Promise.all(devices.map(async (d) => ({
        roomName, hostName: d.name, uniqueCode: d.child.code!,
        qrDataUrl: await QRCode.toDataURL(d.child.code!, { width: 220, margin: 2, errorCorrectionLevel: 'M' }),
      })));
      const location = [data?.lab?.location, roomName].filter(Boolean).join(' • ');
      await downloadQrPrintSheet({ locationLine: location, fileNameBase: roomName, entries });
      toast.success(`QR sheet for ${devices.length} machines downloaded`);
    } catch {
      toast.error('Could not create the QR sheet');
    }
  };

  // ── Render ──────────────────────────────────────────────────────────────
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (isError && status === 404) {
    return (
      <EmptyState
        icon={<Home className="w-7 h-7" />}
        title="Not found"
        description="This part of the layout does not exist or is outside your labs."
        action={<Link to="/app/layout" className="btn-primary">Go to {isAdmin ? 'the layout' : 'my labs'}</Link>}
      />
    );
  }
  if (isError) return <ErrorState message="Could not load the layout." onRetry={refetch} />;

  const can = data?.can ?? { edit: false, child_types: [], assign: false };
  const isRoom = levelType === 'room';
  const canPaste = edit && !!clip && clip.levelType === levelType && clip.items.every((i) => can.child_types.includes(i.item_type));
  const dirty = isDirty(staged);
  const rootLabel = isAdmin ? 'Estate' : 'My labs';

  const totals = children.reduce((acc, c) => {
    const st = c.stats;
    if (st) { acc.devices += st.devices; acc.online += st.online; acc.offline += st.offline; acc.broken += st.broken; acc.faults += st.faults; acc.requests += st.requests; }
    return acc;
  }, { devices: 0, online: 0, offline: 0, broken: 0, faults: 0, requests: 0 });
  const LevelIcon = iconFor(levelType === 'root' ? (isAdmin ? 'building' : 'room') : levelType);
  const levelTone = ({ root: 'sky', building: 'violet', floor: 'brand', room: 'emerald' } as const)[levelType as 'root'] ?? 'brand';
  const title = data?.lab?.name ?? data?.node?.name ?? rootLabel;
  const subtitle = isRoom ? [data?.lab?.code, data?.lab?.location].filter(Boolean).join(' · ') || 'Lab'
    : levelType === 'root' ? (isAdmin ? plural(children.length, 'building') : `${plural(children.length, 'lab')} assigned to you`)
      : `${TYPE_LABEL[levelType] ?? levelType} · ${plural(children.length, levelType === 'building' ? 'floor' : 'room')}`;
  // Each container level has a drawing of its own ("map"); rooms are drawn on the plan itself.
  const mapLabel = isRoom ? null : levelType === 'root' ? (isAdmin ? 'Site' : 'Labs') : levelType === 'building' ? 'Section' : 'Floor plan';
  const effectiveView: ViewMode = viewMode === 'map' && (edit || !mapLabel) ? 'plan' : viewMode;
  const viewOptions = ([
    ...(mapLabel ? [['map', Layers3, mapLabel]] : []),
    ['plan', LayoutGrid, isRoom ? 'Room' : 'Arrange'], ['grid', Grid3x3, 'List'],
  ] as [ViewMode, React.ElementType, string][]);

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Hero: where am I, and how healthy is everything here */}
      <section className="card relative overflow-hidden">
        <div className="relative p-5 flex flex-col lg:flex-row lg:items-center gap-5">
          <div className="flex items-start gap-4 min-w-0 flex-1">
            <IconTile icon={LevelIcon} tone={levelTone} size="lg" />
            <div className="min-w-0 flex-1">
              <nav className="flex items-center gap-1 flex-wrap text-xs mb-1" aria-label="Breadcrumb">
                {parentId != null && (isAdmin || myLabs.length > 1) && (
                  <Link to="/app/layout" className={cn('flex items-center gap-1 text-slate-500 hover:text-brand-600', edit && 'pointer-events-none opacity-50')}>
                    <Home className="w-3 h-3" /> {rootLabel}
                  </Link>
                )}
                {(data?.crumbs ?? []).slice(0, -1).map((c, i) => (
                  <span key={c.id} className="flex items-center gap-1">
                    {(i > 0 || isAdmin || myLabs.length > 1) && <ChevronRight className="w-3 h-3 text-slate-400" />}
                    <Link to={`/app/layout/${c.id}`} className={cn('text-slate-500 hover:text-brand-600', edit && 'pointer-events-none opacity-50')}>{c.name}</Link>
                  </span>
                ))}
              </nav>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white truncate">{title}</h1>
              <p className="text-sm text-slate-500">{subtitle}</p>
            </div>
          </div>

          {isRoom ? (
            <div className="flex flex-wrap gap-2 lg:max-w-[46%]">
              {(['fault', 'request', 'broken', 'online', 'on', 'off'] as DeviceState[]).map((st) => (
                <span key={st} className={cn('inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-xs border border-slate-200 dark:border-slate-700', !counts[st] && 'opacity-40')}>
                  <span className={cn('w-2.5 h-2.5 rounded-full', STATE_STYLE[st].dot)} />
                  <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">{counts[st] ?? 0}</span>
                  <span className="text-slate-500">{STATE_STYLE[st].label}</span>
                </span>
              ))}
            </div>
          ) : totals.devices > 0 ? (
            <div className="flex items-center gap-5 lg:w-[46%]">
              <Ring value={totals.online} total={totals.devices} size={64} label="Machines online" />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                  <span><strong className="tabular-nums">{totals.devices}</strong> <span className="text-slate-500">machines</span></span>
                  <span className="text-red-600 dark:text-red-400"><strong className="tabular-nums">{totals.faults}</strong> open faults</span>
                  <span className="text-slate-600 dark:text-slate-300"><strong className="tabular-nums">{totals.requests}</strong> requests</span>
                </div>
                <HealthBar stats={totals} showLegend />
              </div>
            </div>
          ) : null}
        </div>
        {isRoom && can.assign && data?.lab?.assignments && (
          <div className="relative border-t border-slate-100 dark:border-slate-800 px-5 py-3">
            <LabStaff labId={data.lab.id} labName={data.lab.name} assignments={data.lab.assignments} />
          </div>
        )}
      </section>

      {/* Toolbar */}
      <div className={cn('card px-3 py-2.5 flex flex-wrap items-center gap-2', edit && 'border-brand-300 dark:border-brand-800')}>
        <div className="flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800" role="group" aria-label="View">
          {viewOptions.filter(([m]) => !(edit && m === 'map')).map(([mode, Icon, label]) => (
            <button key={mode} type="button" onClick={() => { setViewMode(mode); if (mode !== 'map') localStorage.setItem(VIEW_KEY, mode); }}
              className={cn('px-3 py-1.5 text-sm rounded-lg flex items-center gap-1.5 font-medium transition-colors',
                effectiveView === mode ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200')}
              aria-pressed={effectiveView === mode}>
              <Icon className="w-4 h-4" />{label}
            </button>
          ))}
        </div>
        {isRoom && hasHubs && effectiveView === 'plan' && (
          <button type="button" className={cn('btn-secondary !py-1.5', showNetwork && '!bg-cyan-50 !border-cyan-300 text-cyan-700 dark:!bg-cyan-950/40')} onClick={() => setShowNetwork((v) => !v)} aria-pressed={showNetwork}>
            <Network className="w-4 h-4" /> Network
          </button>
        )}
        {items.length > 12 && effectiveView !== 'map' && (
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input !py-1.5 pl-8 !w-48" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find by name" aria-label="Find by name" />
          </div>
        )}
        {edit && <span className="text-xs text-slate-600 dark:text-slate-400">Editing · drag to move, Shift-click to select several{!isAdmin && ' · admins are notified'}</span>}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {!edit && isRoom && children.some((c) => c.code) && (
            <button type="button" className="btn-secondary !py-1.5" onClick={downloadQrSheet}><Download className="w-4 h-4" /> QR sheet</button>
          )}
          {!edit && can.edit && (
            <>
              {can.child_types.length > 0 && <button type="button" className="btn-secondary !py-1.5" onClick={() => setModal('quick')}><Zap className="w-4 h-4" /> Quick build</button>}
              <button type="button" className="btn-primary !py-1.5" onClick={() => setEdit(true)}><Pencil className="w-4 h-4" /> Edit</button>
            </>
          )}
          {edit && (
            <>
              <div className="flex">
                <button type="button" className="btn-ghost !px-2" onClick={doUndo} disabled={!undo.length} title="Undo (Ctrl+Z)" aria-label="Undo"><Undo2 className="w-4 h-4" /></button>
                <button type="button" className="btn-ghost !px-2" onClick={doRedo} disabled={!redo.length} title="Redo (Ctrl+Y)" aria-label="Redo"><Redo2 className="w-4 h-4" /></button>
              </div>
              {can.child_types.length > 0 && <button type="button" className="btn-secondary !py-1.5" onClick={() => setModal('add')}><Plus className="w-4 h-4" /> Add</button>}
              <button type="button" className="btn-secondary !py-1.5" onClick={arrange} disabled={!items.length} title="Arrange everything here in a tidy grid"><LayoutGrid className="w-4 h-4" /> Arrange</button>
              <button type="button" className="btn-secondary !py-1.5" onClick={copy} disabled={!items.length} title={selected.size ? 'Copy selected' : 'Copy everything here'}><Copy className="w-4 h-4" /> Copy</button>
              {canPaste && <button type="button" className="btn-secondary !py-1.5" onClick={() => setModal('paste')}><ClipboardPaste className="w-4 h-4" /> Paste {clip!.items.length}</button>}
              <button type="button" className="btn-secondary !py-1.5" onClick={() => setModal('rename')} disabled={selected.size !== 1}><Pencil className="w-4 h-4" /> Rename</button>
              <button type="button" className="btn-secondary !py-1.5 text-red-600" onClick={() => setModal('delete')} disabled={!selected.size}><Trash2 className="w-4 h-4" /> Delete</button>
              <button type="button" className="btn-ghost !py-1.5" onClick={discard} disabled={saving}><X className="w-4 h-4" /> Cancel</button>
              <button type="button" className="btn-primary !py-1.5" onClick={save} disabled={saving || !dirty}>
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save
              </button>
            </>
          )}
        </div>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="flex items-center justify-center h-[420px] card"><Loader2 className="w-6 h-6 animate-spin text-brand-500" /></div>
      ) : items.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<LayoutGrid className="w-7 h-7" />}
            title={parentId == null && !isAdmin ? 'No labs assigned' : 'Nothing here yet'}
            description={parentId == null && !isAdmin
              ? 'Ask an administrator to assign your labs.'
              : can.child_types.length ? 'Add items, or use Quick build to create many at once.' : undefined}
            action={can.child_types.length ? <button className="btn-primary" onClick={() => setModal('quick')}><Zap className="w-4 h-4" /> Quick build</button> : undefined}
          />
        </div>
      ) : effectiveView === 'map' ? (
        levelType === 'building' ? <BuildingSection floors={children} buildingName={title} />
          : levelType === 'root' && isAdmin ? <Skyline buildings={children} />
            : <FloorPlan rooms={children} corridor={levelType === 'floor'} />
      ) : effectiveView === 'plan' ? (
        <PlanCanvas items={visible} edit={edit} selected={selected} showNetwork={showNetwork} onSelect={onSelect} onMove={onMove} onOpen={onOpen} fitKey={fitKey} level={levelType} />
      ) : (
        <GridView items={[...visible].sort(byPlacement)} edit={edit} selected={selected}
          onToggle={(itemId) => onSelect(itemId, true)} onOpen={onOpen} />
      )}

      {/* Dialogs */}
      <AddItemModal open={modal === 'add'} onClose={() => setModal(null)} types={can.child_types} onAdd={addOne} />
      {modal === 'quick' && (
        <QuickBuildModal open onClose={() => setModal(null)} levelType={levelType} canNest={isAdmin}
          onBuild={(nodes) => createTree(nodes, items.length ? nextFreeSpot().x : 0)} />
      )}
      <PasteModal open={modal === 'paste'} clip={clip} onClose={() => setModal(null)} onPaste={(nodes) => createTree(nodes, nextFreeSpot().x)} />
      {/* Mounted only while open, so the field starts with the item's current name. */}
      {modal === 'rename' && selected.size === 1 && (
        <RenameModal
          key={[...selected].join(',')}
          current={(() => { const it = items.find((i) => selected.has(i.child.id)); return it ? { id: it.child.id, name: it.name } : null; })()}
          onClose={() => setModal(null)}
          onRename={(itemId, name) => commit((s) => ({ ...s, names: { ...s.names, [itemId]: name } }))}
        />
      )}
      {modal === 'delete' && (
        <DeleteConfirm ids={[...selected]} names={items.filter((i) => selected.has(i.child.id)).map((i) => i.name)}
          onClose={() => setModal(null)} onConfirm={stageDelete} />
      )}
    </div>
  );
}
