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
    <aside className="relative flex flex-col h-full bg-slate-950 text-slate-300 border-r border-white/5 overflow-hidden">
      <div aria-hidden className="pointer-events-none absolute -top-24 -left-16 w-72 h-72 rounded-full bg-brand-600/25 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute bottom-0 -right-24 w-64 h-64 rounded-full bg-indigo-600/15 blur-3xl" />
      <div className="relative flex items-center gap-3 px-5 py-5">
        <img src="/favicon.svg" alt="" className="w-9 h-9 rounded-xl ring-1 ring-white/10" />
        <div>
          <p className="text-sm font-bold text-white leading-tight tracking-wide">NexusGrid</p>
          <p className="text-[11px] text-slate-400">Lab operations</p>
        </div>
      </div>

      <nav className="relative flex-1 overflow-y-auto px-3 py-2 space-y-1" aria-label="Main">
        <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{role === 'No Roles' ? 'Account' : 'Workspace'}</p>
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
            <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Assigned labs</p>
            {labs.map((lab) => (
              <NavLink
                key={lab.id}
                to={`/app/layout/${lab.room_id}`}
                onClick={onClose}
                className={({ isActive }) => cn('sidebar-link py-1.5 text-xs', isActive && 'active')}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                <span className="truncate">{lab.name}</span>
              </NavLink>
            ))}
          </div>
        )}
      </nav>

      {user && (
        <div className="relative px-3 py-3 border-t border-white/5">
          <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-white/5">
            <button
              onClick={() => { navigate('/app/profile'); onClose?.(); }}
              className="flex items-center gap-3 flex-1 min-w-0 text-left hover:opacity-80"
              title="Your profile"
            >
              <span className="w-8 h-8 bg-gradient-to-br from-brand-400 to-indigo-600 rounded-full flex items-center justify-center shrink-0 text-xs font-bold text-white">
                {user.username.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-white truncate">{user.username}</span>
                <span className="block text-[11px] text-slate-400 truncate">{user.role}</span>
              </span>
            </button>
            <button
              onClick={handleLogout}
              title="Log out"
              aria-label="Log out"
              className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-400 hover:bg-white/10"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
