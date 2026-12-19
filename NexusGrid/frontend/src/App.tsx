import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Suspense, lazy, useEffect } from 'react';
import { useAuthStore } from '@/store/authStore';
import AppLayout from '@/components/layout/AppLayout';
import LoadingScreen from '@/components/common/LoadingScreen';
import { canOpen, type PageKey } from '@/lib/access';

const LoginPage = lazy(() => import('@/pages/auth/LoginPage'));
const LandingPage = lazy(() => import('@/pages/landing/LandingPage'));
const HomePage = lazy(() => import('@/pages/home/HomePage'));
const LayoutPage = lazy(() => import('@/pages/layout/LayoutPage'));
const SystemDetailPage = lazy(() => import('@/pages/system/SystemDetailPage'));
const IssuesPage = lazy(() => import('@/pages/issues/IssuesPage'));
const RequestsPage = lazy(() => import('@/pages/requests/RequestsPage'));
const MaintenancePage = lazy(() => import('@/pages/maintenance/MaintenancePage'));
const MachinesPage = lazy(() => import('@/pages/machines/MachinesPage'));
const ReportsPage = lazy(() => import('@/pages/reports/ReportsPage'));
const PeoplePage = lazy(() => import('@/pages/people/PeoplePage'));
const SettingsPage = lazy(() => import('@/pages/settings/SettingsPage'));
const ProfilePage = lazy(() => import('@/pages/profile/ProfilePage'));

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isInitialized, loggedOut } = useAuthStore();
  const location = useLocation();
  if (!isInitialized) return <LoadingScreen />;
  if (!user) {
    // Come back here after signing in, unless this user just signed out (the next person starts on Home).
    if (location.pathname.startsWith('/app') && !loggedOut) {
      sessionStorage.setItem('login_return_to', location.pathname + location.search);
    }
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

/** Pages a role may not open send the user home (the server refuses the data anyway). */
function Allow({ page, children }: { page: PageKey; children: React.ReactNode }) {
  const role = useAuthStore((s) => s.user?.role);
  if (!canOpen(role, page)) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

/** Old URLs (bookmarks, stored notification links) keep working, query included. */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export default function App() {
  const { initialize, isInitialized } = useAuthStore();

  useEffect(() => {
    initialize();
  }, [initialize]);

  if (!isInitialized) return <LoadingScreen />;

  return (
    <BrowserRouter>
      <Suspense fallback={<LoadingScreen />}>
        <Routes>
          {/* Public */}
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<Navigate to="/login" replace />} />

          {/* Signed-in app */}
          <Route path="/app" element={<ProtectedRoute><AppLayout /></ProtectedRoute>}>
            {/* Home renders the "waiting for access" screen for No Roles accounts. */}
            <Route index element={<HomePage />} />
            <Route path="layout" element={<Allow page="layout"><LayoutPage /></Allow>} />
            <Route path="layout/:id" element={<Allow page="layout"><LayoutPage /></Allow>} />
            <Route path="system/:itemId" element={<Allow page="machine"><SystemDetailPage /></Allow>} />
            <Route path="issues" element={<Allow page="issues"><IssuesPage /></Allow>} />
            <Route path="requests" element={<Allow page="requests"><RequestsPage /></Allow>} />
            <Route path="maintenance" element={<Allow page="maintenance"><MaintenancePage /></Allow>} />
            <Route path="machines" element={<Allow page="machines"><MachinesPage /></Allow>} />
            <Route path="reports" element={<Allow page="reports"><ReportsPage /></Allow>} />
            <Route path="people" element={<Allow page="people"><PeoplePage /></Allow>} />
            <Route path="settings" element={<Allow page="settings"><SettingsPage /></Allow>} />
            <Route path="profile" element={<ProfilePage />} />

            {/* Renamed pages */}
            <Route path="dashboard" element={<Moved to="/app" />} />
            <Route path="faults" element={<Moved to="/app/issues" />} />
            <Route path="resources" element={<Moved to="/app/requests" />} />
            <Route path="monitoring" element={<Moved to="/app/machines" />} />
            <Route path="users" element={<Moved to="/app/people" />} />
            <Route path="admin" element={<Moved to="/app/settings" />} />
            <Route path="admin-controls" element={<Moved to="/app/settings" />} />
            <Route path="admin-oversight" element={<Moved to="/app/reports" />} />
            <Route path="*" element={<Navigate to="/app" replace />} />
          </Route>

          {/* Legacy top-level redirects */}
          <Route path="/dashboard" element={<Navigate to="/app" replace />} />
          <Route path="/layout" element={<Navigate to="/app/layout" replace />} />
          <Route path="/faults" element={<Navigate to="/app/issues" replace />} />
          <Route path="/resources" element={<Navigate to="/app/requests" replace />} />
          <Route path="/reports" element={<Navigate to="/app/reports" replace />} />
          <Route path="/monitoring" element={<Navigate to="/app/machines" replace />} />
          <Route path="/users" element={<Navigate to="/app/people" replace />} />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
