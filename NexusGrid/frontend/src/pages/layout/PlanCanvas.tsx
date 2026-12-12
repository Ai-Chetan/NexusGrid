/**
 * The floor plan: one absolutely-positioned tile per item on a 24px grid.
 *
 * Plain DOM + CSS transforms, no graph library. Tiles are memoised and only
 * the dragged tiles re-render while a drag is in progress, so a room with
 * several hundred machines stays responsive.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { LayoutChild } from '@/types';
import { CONTAINER_TYPES, STATE_STYLE, deviceState, iconFor, snap, tileSize, TYPE_LABEL } from './itemMeta';

export interface PlanItem {
  child: LayoutChild;
  x: number;
  y: number;
  name: string;
}

interface TileProps {
  item: PlanItem;
  dx: number;
  dy: number;
  selected: boolean;
  edit: boolean;
  onPointerDown: (e: React.PointerEvent, id: number) => void;
  onOpen: (child: LayoutChild) => void;
}

const Tile = memo(function Tile({ item, dx, dy, selected, edit, onPointerDown, onOpen }: TileProps) {
  const { child } = item;
  const size = tileSize(child.item_type);
  const Icon = iconFor(child.item_type);
  const isContainer = CONTAINER_TYPES.has(child.item_type);
  const state = isContainer ? null : STATE_STYLE[deviceState(child)];
  return (
    <button
      type="button"
      data-tile={child.id}
      onPointerDown={edit ? (e) => onPointerDown(e, child.id) : undefined}
      onClick={edit ? undefined : () => onOpen(child)}
      title={`${item.name}${state ? ` · ${state.label}` : ''}`}
      className={cn(
        'absolute left-0 top-0 rounded-xl border-2 bg-white dark:bg-slate-900 text-left px-2.5 py-2 shadow-sm',
        'flex flex-col justify-between select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
        state ? state.ring : 'border-slate-200 dark:border-slate-700',
        edit ? 'cursor-grab active:cursor-grabbing touch-none' : 'cursor-pointer hover:shadow-md hover:-translate-y-px transition-shadow',
        selected && 'ring-2 ring-brand-500 ring-offset-1 dark:ring-offset-slate-950',
      )}
      style={{ width: size.w, height: size.h, transform: `translate(${item.x + dx}px, ${item.y + dy}px)` }}
    >
      <span className="flex items-center gap-1.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0 text-slate-500 dark:text-slate-400" />
        <span className="text-[11px] text-slate-500 truncate">{TYPE_LABEL[child.item_type] ?? child.item_type}</span>
        {state && <span className={cn('ml-auto w-2.5 h-2.5 rounded-full shrink-0', state.dot)} />}
      </span>
      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">{item.name}</span>
      {isContainer && (
        <span className="text-[11px] text-slate-500">{child.child_count ?? 0} inside</span>
      )}
    </button>
  );
});

/**
 * Place every item: keep its saved position unless that grid cell is already
 * taken (or it was never placed), in which case use the next free cell.
 * Items saved on top of each other no longer stack invisibly.
 */
export function autoPlace(children: LayoutChild[]): Map<number, { x: number; y: number }> {
  const out = new Map<number, { x: number; y: number }>();
  if (!children.length) return out;
  const { stepX, stepY } = tileSize(children[0].item_type);
  const cols = Math.max(4, Math.ceil(Math.sqrt(children.length) * 1.4));
  const taken = new Set<string>();
  const key = (cx: number, cy: number) => `${cx},${cy}`;
  const pending: LayoutChild[] = [];
  const atOrigin = children.filter((c) => c.x === 0 && c.y === 0).length;
  for (const c of children) {
    const neverPlaced = c.x === 0 && c.y === 0 && atOrigin > 1;
    const cx = Math.round(c.x / stepX);
    const cy = Math.round(c.y / stepY);
    if (neverPlaced || c.x < 0 || c.y < 0 || taken.has(key(cx, cy))) {
      pending.push(c);
      continue;
    }
    taken.add(key(cx, cy));
    out.set(c.id, { x: snap(c.x), y: snap(c.y) });
  }
  let cursor = 0;
  for (const c of pending) {
    while (taken.has(key(cursor % cols, Math.floor(cursor / cols)))) cursor++;
    const cx = cursor % cols;
    const cy = Math.floor(cursor / cols);
    taken.add(key(cx, cy));
    out.set(c.id, { x: snap(cx * stepX), y: snap(cy * stepY) });
  }
  return out;
}

interface Props {
  items: PlanItem[];
  edit: boolean;
  selected: Set<number>;
  showNetwork: boolean;
  onSelect: (id: number | null, additive: boolean) => void;
  onMove: (ids: number[], dx: number, dy: number) => void;
  onOpen: (child: LayoutChild) => void;
  /** Change to request a re-fit (e.g. after Arrange). */
  fitKey?: number;
}

const PAD = 48;

export default function PlanCanvas({ items, edit, selected, showNetwork, onSelect, onMove, onOpen, fitKey = 0 }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [drag, setDrag] = useState<{ ids: Set<number>; dx: number; dy: number } | null>(null);
  const dragRef = useRef<{ ids: Set<number>; startX: number; startY: number; dx: number; dy: number; moved: boolean } | null>(null);
  const frame = useRef<number | null>(null);

  const bounds = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const it of items) {
      const s = tileSize(it.child.item_type);
      w = Math.max(w, it.x + s.w);
      h = Math.max(h, it.y + s.h);
    }
    return { w: w + PAD * 2, h: h + PAD * 2 };
  }, [items]);

  const fit = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    const s = Math.min(1.2, (el.clientWidth - 8) / bounds.w, (el.clientHeight - 8) / bounds.h);
    setScale(Math.max(0.3, Math.round(s * 100) / 100));
  }, [bounds.w, bounds.h]);

  // Fit when the set of items changes (navigating levels), not on every move.
  const itemKey = items.map((i) => i.child.id).join(',');
  useLayoutEffect(() => { fit(); }, [itemKey, fitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = useCallback((e: React.PointerEvent, id: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    let ids: Set<number>;
    if (selected.has(id) && !additive) {
      ids = new Set(selected);
    } else {
      onSelect(id, additive);
      ids = additive ? new Set([...selected, id]) : new Set([id]);
    }
    dragRef.current = { ids, startX: e.clientX, startY: e.clientY, dx: 0, dy: 0, moved: false };
  }, [onSelect, selected]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      d.dx = snap((e.clientX - d.startX) / scale);
      d.dy = snap((e.clientY - d.startY) / scale);
      if (d.dx || d.dy) d.moved = true;
      if (frame.current == null) {
        frame.current = requestAnimationFrame(() => {
          frame.current = null;
          const cur = dragRef.current;
          if (cur) setDrag({ ids: cur.ids, dx: cur.dx, dy: cur.dy });
        });
      }
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (d?.moved && (d.dx || d.dy)) onMove([...d.ids], d.dx, d.dy);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [onMove, scale]);

  const lines = useMemo(() => {
    if (!showNetwork) return [];
    const hubs = items.filter((i) => i.child.hub);
    if (!hubs.length) return [];
    const centre = (i: PlanItem) => {
      const s = tileSize(i.child.item_type);
      return { x: i.x + s.w / 2 + PAD, y: i.y + s.h / 2 + PAD };
    };
    const hubCentres = hubs.map(centre);
    return items
      .filter((i) => !i.child.hub && i.child.item_type !== 'ups' && i.child.item_type !== 'rack' && !CONTAINER_TYPES.has(i.child.item_type))
      .map((i) => {
        const c = centre(i);
        // Each device links to its nearest switch/router.
        const h = hubCentres.reduce((best, cur) => (Math.hypot(cur.x - c.x, cur.y - c.y) < Math.hypot(best.x - c.x, best.y - c.y) ? cur : best));
        return { id: i.child.id, x1: h.x, y1: h.y, x2: c.x, y2: c.y };
      });
  }, [items, showNetwork]);

  return (
    <div className="relative">
      <div
        ref={viewport}
        className="w-full overflow-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
        style={{ height: 'calc(100vh - 250px)', minHeight: 420 }}
        onPointerDown={(e) => { if (edit && e.target === e.currentTarget) onSelect(null, false); }}
      >
        <div style={{ width: bounds.w * scale, height: bounds.h * scale }} className="relative">
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{
              width: bounds.w, height: bounds.h, transform: `scale(${scale})`,
              backgroundImage: edit ? 'radial-gradient(circle, rgb(148 163 184 / 0.35) 1px, transparent 1px)' : undefined,
              backgroundSize: edit ? '24px 24px' : undefined,
            }}
            onPointerDown={(e) => { if (edit && e.target === e.currentTarget) onSelect(null, false); }}
          >
            {lines.length > 0 && (
              <svg className="absolute inset-0 pointer-events-none" width={bounds.w} height={bounds.h} aria-hidden>
                {lines.map((l) => (
                  <line key={l.id} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} className="stroke-cyan-400/60 dark:stroke-cyan-500/50" strokeWidth={1.5} />
                ))}
              </svg>
            )}
            <div className="absolute" style={{ left: PAD, top: PAD }}>
              {items.map((it) => {
                const dragging = drag?.ids.has(it.child.id);
                return (
                  <Tile
                    key={it.child.id}
                    item={it}
                    dx={dragging ? drag!.dx : 0}
                    dy={dragging ? drag!.dy : 0}
                    selected={selected.has(it.child.id)}
                    edit={edit}
                    onPointerDown={onPointerDown}
                    onOpen={onOpen}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="absolute bottom-3 right-3 flex flex-col rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow">
        <button type="button" aria-label="Zoom in" className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700" onClick={() => setScale((s) => Math.min(2, +(s + 0.1).toFixed(2)))}><Plus className="w-4 h-4" /></button>
        <button type="button" aria-label="Zoom out" className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700" onClick={() => setScale((s) => Math.max(0.3, +(s - 0.1).toFixed(2)))}><Minus className="w-4 h-4" /></button>
        <button type="button" aria-label="Fit to screen" className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700" onClick={fit}><Maximize2 className="w-4 h-4" /></button>
      </div>
    </div>
  );
}
