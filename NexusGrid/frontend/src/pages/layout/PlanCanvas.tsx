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
import { CONTAINER_TYPES, snap, tileSize } from './itemMeta';
import { TileVisual, tileLabel } from './Tiles';
import { useTheme } from '@/hooks/useTheme';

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
  isDark: boolean;
  compact: boolean;
  onPointerDown: (e: React.PointerEvent, id: number) => void;
  onOpen: (child: LayoutChild) => void;
}

const Tile = memo(function Tile({ item, dx, dy, selected, edit, isDark, compact, onPointerDown, onOpen }: TileProps) {
  const { child } = item;
  const size = tileSize(child.item_type);
  const isDevice = !CONTAINER_TYPES.has(child.item_type);

  return (
    <button
      type="button"
      data-tile={child.id}
      onPointerDown={edit ? (e) => onPointerDown(e, child.id) : undefined}
      onClick={edit ? undefined : () => onOpen(child)}
      title={tileLabel(child, item.name)}
      aria-label={tileLabel(child, item.name)}
      className={cn(
        'group absolute left-0 top-0 text-left select-none rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
        isDevice
          ? 'hover:bg-slate-100/70 dark:hover:bg-slate-800/50 hover:z-10'
          : 'overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm hover:shadow-md transition-shadow',
        edit ? 'cursor-grab active:cursor-grabbing touch-none' : 'cursor-pointer',
        selected && 'ring-2 ring-brand-500 bg-brand-50/60 dark:bg-brand-950/30',
      )}
      style={{ width: size.w, height: size.h, transform: `translate(${item.x + dx}px, ${item.y + dy}px)` }}
    >
      <TileVisual child={child} name={item.name} isDark={isDark} compact={compact} />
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
  /** Level being shown: picks the backdrop (campus, building, floor, lab floor). */
  level?: string;
}

const GRID = 'bg-[radial-gradient(rgba(100,116,139,0.18)_1px,transparent_1px)] dark:bg-[radial-gradient(rgba(148,163,184,0.12)_1px,transparent_1px)] bg-[size:24px_24px]';
const BACKDROP: Record<string, string> = {
  root: `${GRID} bg-slate-50 dark:bg-slate-950`,
  building: `${GRID} bg-slate-50 dark:bg-slate-950`,
  floor: `${GRID} bg-slate-50 dark:bg-slate-950`,
  room: `${GRID} bg-white dark:bg-slate-950`,
};

const PAD = 48;
const ROOM_PAD = 88;

/** The room drawn around its machines: walls, a door, windows and the front board. */
function RoomShell({ w, h }: { w: number; h: number }) {
  const inset = 28;
  return (
    <div aria-hidden className="absolute pointer-events-none" style={{ left: inset, top: inset, width: w - inset * 2, height: h - inset * 2 }}>
      <div className="absolute inset-0 rounded-sm border-[6px] border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 bg-[linear-gradient(rgba(148,163,184,0.12)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,0.12)_1px,transparent_1px)] bg-[size:48px_48px]" />
      {/* front board */}
      <div className="absolute left-1/2 -translate-x-1/2 top-[6px] w-1/3 min-w-[120px] h-3 rounded-b bg-slate-700 dark:bg-slate-500 flex items-center justify-center">
        <span className="text-[8px] font-medium tracking-wide text-white/80">BOARD</span>
      </div>
      {/* door: a gap in the bottom wall with its swing */}
      <div className="absolute bottom-0 left-10 w-14 h-[6px] bg-white dark:bg-slate-900" />
      <svg className="absolute left-10 bottom-[6px] overflow-visible" width="56" height="56">
        <path d="M0 56 A56 56 0 0 1 56 0" fill="none" className="stroke-slate-300 dark:stroke-slate-600" strokeWidth="1.5" strokeDasharray="4 3" />
        <line x1="0" y1="56" x2="0" y2="0" className="stroke-slate-400 dark:stroke-slate-500" strokeWidth="2" />
      </svg>
      {/* windows on the right wall */}
      {[0.25, 0.55].map((t) => (
        <div key={t} className="absolute -right-[6px] w-[6px] h-14 bg-sky-100 dark:bg-sky-900/60 border-y border-slate-300 dark:border-slate-600" style={{ top: `${t * 100}%` }} />
      ))}
    </div>
  );
}

export default function PlanCanvas({ items, edit, selected, showNetwork, onSelect, onMove, onOpen, fitKey = 0, level = 'room' }: Props) {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const isRoomLevel = level === 'room';
  const pad = isRoomLevel ? ROOM_PAD : PAD;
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
    return { w: w + pad * 2, h: h + pad * 2 };
  }, [items, pad]);

  const fit = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    // Fit the width, but never below a readable zoom: wide plans scroll instead.
    const isRoom = level === 'room';
    const fitW = (el.clientWidth - 16) / bounds.w;
    const fitH = (window.innerHeight - 300) / bounds.h;
    const readable = isRoom ? 0.6 : 0.55;
    const s = Math.min(isRoom ? 1 : 1.15, Math.max(Math.min(fitW, fitH), Math.min(readable, fitW < readable ? readable : fitW)));
    setScale(Math.max(0.3, Math.round(s * 100) / 100));
  }, [bounds.w, bounds.h, level]);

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

  // Level of detail: artwork for normal rooms, light tiles for very large ones or far zoom.
  const compact = items.length > 160 || scale < 0.55;

  const lines = useMemo(() => {
    if (!showNetwork) return [];
    const hubs = items.filter((i) => i.child.hub);
    if (!hubs.length) return [];
    const centre = (i: PlanItem) => {
      const s = tileSize(i.child.item_type);
      return { x: i.x + s.w / 2 + pad, y: i.y + s.h / 2 + pad };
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
  }, [items, showNetwork, pad]);

  return (
    <div className="relative">
      <div
        ref={viewport}
        className={cn('w-full overflow-auto rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-inner', BACKDROP[level] ?? BACKDROP.room, isRoomLevel && '!bg-slate-100 dark:!bg-slate-950 !bg-none')}
        style={{ height: `min(calc(100vh - 240px), ${Math.max(380, Math.round(bounds.h * scale) + 24)}px)` }}
        onPointerDown={(e) => { if (edit && e.target === e.currentTarget) onSelect(null, false); }}
      >
        <div style={{ width: bounds.w * scale, height: bounds.h * scale, minWidth: '100%', minHeight: '100%' }} className="relative flex items-center justify-center">
          <div style={{ width: bounds.w * scale, height: bounds.h * scale }} className="relative shrink-0">
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{
              width: bounds.w, height: bounds.h, transform: `scale(${scale})`,
              backgroundImage: edit ? 'radial-gradient(circle, rgb(59 130 246 / 0.35) 1.2px, transparent 1.2px)' : undefined,
              backgroundSize: edit ? '24px 24px' : undefined,
            }}
            onPointerDown={(e) => { if (edit && e.target === e.currentTarget) onSelect(null, false); }}
          >
            {isRoomLevel && <RoomShell w={bounds.w} h={bounds.h} />}
            {/* After the room shell: drawn first, the shell's floor covered every line. */}
            {lines.length > 0 && (
              <svg className="absolute inset-0 pointer-events-none z-[1]" width={bounds.w} height={bounds.h} aria-hidden>
                {lines.map((l) => (
                  <line key={l.id} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} className="stroke-cyan-500/80 dark:stroke-cyan-400/70" strokeWidth={1.75} strokeDasharray="4 4" />
                ))}
              </svg>
            )}
            <div className="absolute" style={{ left: pad, top: pad }}>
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
                    isDark={isDark}
                    compact={compact}
                    onPointerDown={onPointerDown}
                    onOpen={onOpen}
                  />
                );
              })}
            </div>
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
