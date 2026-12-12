import { NavLink, useNavigate } from 'react-router-dom';
import { LogOut, UserCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import { useAbilities } from '@/lib/access';
import ScanButton from '@/components/common/ScanButton';
import { NAV } from './nav';

export default function Sidebar({ onClose }: { onClose?: () => void }) {
  const { user, labs, logout } = useAuthStore();
  const { role, hasAccess, isAdmin } = useAbilities();
  const navigate = useNavigate();
  const items = NAV[role] ?? [];

  const handleLogout = async () => {
    await logout();
    toast.success('Logged out');
    navigate('/login');
  };

  return (
    <aside className="flex flex-col h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-700/60">
      <div className="flex items-center gap-2.5 px-5 py-5 border-b border-slate-100 dark:border-slate-700/60">
        <img src="/favicon.svg" alt="" className="w-8 h-8 rounded-lg" />
        <div>
          <p className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-tight">NexusGrid</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">Lab Management</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-0.5" aria-label="Main">
        {items.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} onClick={onClose} className={({ isActive }) => cn('sidebar-link', isActive && 'active')}>
            <Icon className="w-4.5 h-4.5 shrink-0" />
            <span className="flex-1">{label}</span>
          </NavLink>
        ))}
        {hasAccess && <ScanButton onDone={onClose} />}
        {!hasAccess && (
          <NavLink to="/app" end onClick={onClose} className={({ isActive }) => cn('sidebar-link', isActive && 'active')}>
            <UserCircle className="w-4.5 h-4.5 shrink-0" />
            <span className="flex-1">Access</span>
          </NavLink>
        )}

        {!isAdmin && labs.length > 0 && (
          <div className="pt-4">
            <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Assigned labs</p>
            {labs.map((lab) => (
              <NavLink
                key={lab.id}
                to={`/app/layout/${lab.room_id}`}
                onClick={onClose}
                className={({ isActive }) => cn('sidebar-link py-1.5 text-xs', isActive && 'active')}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-brand-500 shrink-0" />
                <span className="truncate">{lab.name}</span>
              </NavLink>
            ))}
          </div>
        )}
      </nav>

      {user && (
        <div className="px-3 py-3 border-t border-slate-100 dark:border-slate-700/60">
          <div className="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-800">
            <button
              onClick={() => { navigate('/app/profile'); onClose?.(); }}
              className="flex items-center gap-3 flex-1 min-w-0 text-left hover:opacity-80"
              title="Your profile"
            >
              <span className="w-8 h-8 bg-brand-100 rounded-full flex items-center justify-center shrink-0 text-xs font-bold text-brand-700">
                {user.username.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">{user.username}</span>
                <span className="block text-xs text-slate-500 dark:text-slate-400 truncate">{user.role}</span>
              </span>
            </button>
            <button
              onClick={handleLogout}
              title="Log out"
              aria-label="Log out"
              className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
