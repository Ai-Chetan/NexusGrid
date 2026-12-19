import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Megaphone, Menu, Moon, Sun } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTheme } from '@/hooks/useTheme';
import { useAbilities } from '@/lib/access';
import { useAuthStore } from '@/store/authStore';
import { apiError, notificationsApi } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import ScanButton from '@/components/common/ScanButton';
import type { NotificationItem, PaginatedResponse } from '@/types';
import { PAGE_TITLES } from './nav';

const relationLabel: Record<NotificationItem['related_to'], string> = {
  fault_report: 'Fault',
  fault_status_update: 'Fault status',
  resource_request: 'Request',
  resource_status_update: 'Request status',
  equipment_request: 'Equipment request',
  equipment_status_update: 'Equipment status',
  admin_message: 'Admin message',
  system_alert: 'Machine alert',
  layout_change: 'Layout change',
};

/** Short two-tone chime when new notifications arrive (only after the user has interacted). */
function useChime(unreadCount: number) {
  const prev = useRef(-1);
  const interacted = useRef(false);
  useEffect(() => {
    const mark = () => { interacted.current = true; };
    window.addEventListener('pointerdown', mark, { once: true });
    window.addEventListener('keydown', mark, { once: true });
    return () => { window.removeEventListener('pointerdown', mark); window.removeEventListener('keydown', mark); };
  }, []);
  useEffect(() => {
    const increased = prev.current >= 0 && unreadCount > prev.current;
    prev.current = unreadCount;
    if (!increased || !interacted.current || document.visibilityState !== 'visible') return;
    try {
      const Ctor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      const gain = ctx.createGain();
      gain.connect(ctx.destination);
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
      [[880, 0, 0.14], [1174.66, 0.12, 0.32]].forEach(([f, start, stop]) => {
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.setValueAtTime(f, t + start);
        o.connect(gain);
        o.start(t + start);
        o.stop(t + stop);
      });
      window.setTimeout(() => void ctx.close(), 600);
    } catch {
      // Audio may be blocked; the badge still updates.
    }
  }, [unreadCount]);
}

function Notifications({ isAdmin }: { isAdmin: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [message, setMessage] = useState('');
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Badge: one tiny request a minute. The list loads only when the panel opens.
  const { data: unread } = useQuery<PaginatedResponse<NotificationItem>>({
    queryKey: ['notifications', 'unread-count'],
    queryFn: () => notificationsApi.list({ unread: true, page: 1, page_size: 1 }).then((r) => r.data),
    refetchInterval: 60_000,
  });
  // Pages of 20, with "Show older" (only the newest 20 could be seen before).
  const list = useInfiniteQuery<PaginatedResponse<NotificationItem>>({
    queryKey: ['notifications', 'list'],
    queryFn: ({ pageParam }) => notificationsApi.list({ page: pageParam as number, page_size: 20 }).then((r) => r.data),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.total_pages ? last.page + 1 : undefined),
    enabled: open,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const markRead = useMutation({ mutationFn: (id: number) => notificationsApi.update(id, { is_read: true }), onSuccess: refresh });
  const clearRead = useMutation({ mutationFn: () => notificationsApi.clear('read'), onSuccess: refresh });
  const markAll = useMutation({ mutationFn: () => notificationsApi.markAllRead(), onSuccess: refresh });
  const sendingRef = useRef(false);
  const broadcast = useMutation({
    mutationFn: () => notificationsApi.broadcast(message.trim()),
    onSuccess: () => { setMessage(''); setBroadcastOpen(false); toast.success('Sent to everyone with access'); refresh(); },
    onError: (e) => toast.error(apiError(e, 'Could not send the message')),
    onSettled: () => { sendingRef.current = false; },
  });
  // A double click used to send the broadcast twice (isPending only updates after a render).
  const sendBroadcast = () => {
    if (sendingRef.current || !message.trim()) return;
    sendingRef.current = true;
    broadcast.mutate();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  const unreadCount = unread?.count ?? 0;
  useChime(unreadCount);
  const items = list.data?.pages.flatMap((pg) => pg.results) ?? [];
  const total = list.data?.pages[0]?.count ?? 0;

  const openItem = async (n: NotificationItem) => {
    if (!n.is_read) await markRead.mutateAsync(n.id);
    setOpen(false);
    const target = n.target_url || '';
    navigate(target.startsWith('/app') ? target : '/app');
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-label={`Notifications${unreadCount ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={open}
        className="relative w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[10px] leading-4 text-center">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
      {open && (
        // Phones: pinned to the screen edges (anchored to the bell it ran off the left side).
        <div className="fixed left-2 right-2 top-14 sm:absolute sm:left-auto sm:right-0 sm:top-auto mt-2 sm:w-[24rem] card p-3 z-50 bg-white dark:bg-slate-900"
          role="dialog" aria-label="Notifications">
          <div className="flex items-center justify-between mb-2 gap-2">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Notifications</p>
            <div className="flex items-center gap-3 text-xs">
              {isAdmin && (
                <button type="button" onClick={() => setBroadcastOpen((v) => !v)} className="text-brand-600 flex items-center gap-1">
                  <Megaphone className="w-3.5 h-3.5" /> Broadcast
                </button>
              )}
              <button type="button" disabled={!unreadCount} onClick={() => markAll.mutate()} className="text-brand-600 disabled:text-slate-400">Mark all read</button>
              <button type="button" disabled={!items.length} onClick={() => clearRead.mutate()} className="text-slate-500 disabled:text-slate-400">Clear read</button>
            </div>
          </div>
          {isAdmin && broadcastOpen && (
            <div className="mb-2 p-2 rounded-lg border border-brand-200 bg-brand-50 dark:bg-slate-800 dark:border-slate-700">
              <textarea className="input text-sm" rows={2} placeholder="Message to everyone with access…" value={message} maxLength={1000}
                onChange={(e) => setMessage(e.target.value)} aria-label="Broadcast message" />
              <div className="mt-1.5 flex items-center justify-between">
                <span className="text-[11px] text-slate-500">{message.length}/1000</span>
                <button type="button" disabled={broadcast.isPending || !message.trim()} onClick={sendBroadcast} className="btn-primary !px-3 !py-1.5 text-xs">
                  {broadcast.isPending ? 'Sending…' : 'Send'}
                </button>
              </div>
            </div>
          )}
          {list.isLoading ? (
            <p className="text-xs text-slate-500 py-2">Loading…</p>
          ) : list.isError ? (
            <p className="text-xs text-red-600 py-2">Could not load notifications. <button type="button" className="underline" onClick={() => list.refetch()}>Retry</button></p>
          ) : items.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No notifications</p>
          ) : (
            <ul className="space-y-1.5 max-h-[min(24rem,calc(100dvh-10rem))] overflow-y-auto">
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => openItem(n)}
                    className={`w-full text-left p-2.5 rounded-lg border ${n.is_read
                      ? 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      : 'border-brand-200 bg-brand-50 dark:bg-brand-950/40 dark:border-brand-800 hover:bg-brand-100 dark:hover:bg-brand-900/40'}`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-medium">{relationLabel[n.related_to] ?? 'Notice'}</span>
                      <span>{timeAgo(n.created_at)}</span>
                    </div>
                    <p className="text-sm text-slate-800 dark:text-slate-100 mt-1 break-words">{n.message}</p>
                  </button>
                </li>
              ))}
              {list.hasNextPage && (
                <li>
                  <button type="button" className="w-full text-xs text-brand-600 py-2 disabled:text-slate-400" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
                    {list.isFetchingNextPage ? 'Loading…' : `Show older (${items.length} of ${total})`}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default function Header({ onSidebarToggle }: { onSidebarToggle: () => void }) {
  const { pathname } = useLocation();
  const { theme, toggle } = useTheme();
  const { hasAccess, isAdmin, role } = useAbilities();
  const labs = useAuthStore((st) => st.labs);
  const title = PAGE_TITLES.find(([re]) => re.test(pathname))?.[1] ?? 'NexusGrid';

  return (
    <header className="h-14 px-3 lg:px-8 flex items-center justify-between bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 z-20">
      <div className="flex items-center gap-2 min-w-0">
        <button
          onClick={onSidebarToggle}
          aria-label="Open menu"
          className="lg:hidden w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Menu className="w-5 h-5" />
        </button>
        {/* Phones: page title. Desktop: the page shows its own title, so show context instead. */}
        <h2 className="lg:hidden text-base font-semibold text-slate-900 dark:text-slate-100 truncate">{title}</h2>
        <div className="hidden lg:flex items-center gap-2 text-xs text-slate-500">
          <span>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          {role !== 'No Roles' && (
            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium">
              {role}{!isAdmin && labs.length ? ` · ${labs.length} lab${labs.length > 1 ? 's' : ''}` : ''}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1">
        {/* QR scanning happens on phones: keep it one tap away in the header there. */}
        {hasAccess && <ScanButton compact className="lg:hidden" />}
        {hasAccess && <Notifications isAdmin={isAdmin} />}
        <button
          onClick={toggle}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>
    </header>
  );
}
