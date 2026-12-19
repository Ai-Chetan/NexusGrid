import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';

/** List filters that live in the URL, so home-page links like ?status=open&sort=risk work. */
export function useListParams(defaults: Record<string, string>) {
  const [params, setParams] = useSearchParams();
  // A deep link (?highlight=<id>) must find the item whatever its status: widen the status default.
  const linked = params.has('highlight') && 'status' in defaults ? { ...defaults, status: 'all' } : defaults;
  const get = (k: string) => params.get(k) ?? linked[k] ?? '';
  /** Sent to the API so it answers with the page that holds the linked item. */
  const highlight = params.get('highlight') ?? undefined;
  const set = (patch: Record<string, string>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(patch)) {
      if (!v || v === defaults[k]) next.delete(k); else next.set(k, v);
    }
    if (!('page' in patch)) next.delete('page');
    return next;
  }, { replace: true });
  return { get, set, params, highlight };
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  if (synced !== value) { setSynced(value); setDraft(value); }   // value changed from outside (URL)
  return (
    <div className="relative flex-1 min-w-44">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
      <input
        className="input pl-9"
        value={draft}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          window.clearTimeout(timer.current);
          const v = e.target.value;
          timer.current = window.setTimeout(() => onChange(v), 300);
        }}
      />
    </div>
  );
}

export function Pager({ page, totalPages, count, onPage }: { page: number; totalPages: number; count: number; onPage: (p: number) => void }) {
  if (totalPages <= 1) return <p className="px-4 py-2 text-xs text-slate-500">{count} total</p>;
  return (
    <div className="px-4 py-2 border-t border-slate-100 dark:border-slate-700 flex items-center justify-between text-xs text-slate-500">
      <span>{count} total · page {page} of {totalPages}</span>
      <span className="flex gap-1">
        <button className="btn-ghost !p-1.5" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft className="w-4 h-4" /></button>
        <button className="btn-ghost !p-1.5" disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight className="w-4 h-4" /></button>
      </span>
    </div>
  );
}

/** Scroll to and briefly highlight ?highlight=<id> (notification deep links). */
export function useHighlight(ids: number[] | undefined, param = 'highlight', shownPage?: number) {
  const [params, setParams] = useSearchParams();
  const target = params.get(param) ? Number(params.get(param)) : null;
  const [active, setActive] = useState<number | null>(target);
  const [lastTarget, setLastTarget] = useState(target);
  if (target !== lastTarget) { setLastTarget(target); if (target) setActive(target); }
  useEffect(() => {
    if (!active || !ids?.includes(active)) return;
    const t1 = window.setTimeout(() => document.getElementById(`row-${active}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
    const t2 = window.setTimeout(() => {
      setActive(null);
      setParams((p) => {
        const n = new URLSearchParams(p);
        n.delete(param);
        // Stay where the link landed: keep its page and the widened status filter.
        if (shownPage && shownPage > 1) n.set('page', String(shownPage));
        if (!n.has('status')) n.set('status', 'all');
        return n;
      }, { replace: true });
    }, 4000);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [active, ids, param, setParams, shownPage]);
  return active;
}
