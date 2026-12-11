import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Suspense, lazy, useEffect } from 'react';
import { useAuthStore } from '@/store/authStore';
import AppLayout from '@/components/layout/AppLayout';
import LoadingScreen from '@/components/common/LoadingScreen';

import type { User } from '@/types';

const LoginPage = lazy(() => import('@/pages/auth/LoginPage'));
const SignUpPage = lazy(() => import('@/pages/auth/SignUpPage'));
const LandingPage = lazy(() => import('@/pages/landing/LandingPage'));
const DashboardPage = lazy(() => import('@/pages/dashboard/DashboardPage'));
const LayoutPage = lazy(() => import('@/pages/layout/LayoutPage'));
const FaultsPage = lazy(() => import('@/pages/faults/FaultsPage'));
const ResourcesPage = lazy(() => import('@/pages/resources/ResourcesPage'));
const ReportsPage = lazy(() => import('@/pages/reports/ReportsPage'));
const MonitoringPage = lazy(() => import('@/pages/monitoring/MonitoringPage'));
const SystemDetailPage = lazy(() => import('@/pages/system/SystemDetailPage'));
const UsersPage = lazy(() => import('@/pages/users/UsersPage'));
const AdminSettingsPage = lazy(() => import('@/pages/admin/AdminSettingsPage'));
const ProfilePage = lazy(() => import('@/pages/profile/ProfilePage'));

type Role = User['role'];

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isInitialized } = useAuthStore();
  const location = useLocation();
  if (!isInitialized) return <LoadingScreen />;
  if (!user) {
    if (location.pathname.startsWith('/app')) {
      sessionStorage.setItem('login_return_to', location.pathname + location.search);
    }
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function RoleRoute({ children, allowedRoles }: { children: React.ReactNode; allowedRoles: Role[] }) {
  const { user, isInitialized } = useAuthStore();
  if (!isInitialized) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (!allowedRoles.includes(user.role)) return <Navigate to="/app/dashboard" replace />;
  return <>{children}</>;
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
          <Route path="/signup" element={<SignUpPage />} />

          {/* Protected app */}
          <Route
            path="/app"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/app/dashboard" replace />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="layout" element={<LayoutPage />} />
            <Route path="layout/:id" element={<LayoutPage />} />
            <Route path="faults" element={<FaultsPage />} />
            <Route path="resources" element={<ResourcesPage />} />
            <Route path="reports" element={<RoleRoute allowedRoles={['Administrator', 'Lab Assistant']}><ReportsPage /></RoleRoute>} />
            <Route path="monitoring" element={<RoleRoute allowedRoles={['Administrator', 'Lab Incharge', 'Lab Assistant']}><MonitoringPage /></RoleRoute>} />
            <Route path="system/:itemId" element={<SystemDetailPage />} />
            <Route path="users" element={<RoleRoute allowedRoles={['Administrator']}><UsersPage /></RoleRoute>} />
            <Route path="admin" element={<RoleRoute allowedRoles={['Administrator']}><AdminSettingsPage /></RoleRoute>} />
            {/* Admin Controls removed (broadcast lives in notifications); oversight merged into Reports */}
            <Route path="admin-controls" element={<Navigate to="/app/admin" replace />} />
            <Route path="admin-oversight" element={<Navigate to="/app/reports" replace />} />
            <Route path="profile" element={<ProfilePage />} />
          </Route>

          {/* Legacy redirects */}
          <Route path="/dashboard" element={<Navigate to="/app/dashboard" replace />} />
          <Route path="/layout" element={<Navigate to="/app/layout" replace />} />
          <Route path="/faults" element={<Navigate to="/app/faults" replace />} />
          <Route path="/resources" element={<Navigate to="/app/resources" replace />} />
          <Route path="/reports" element={<Navigate to="/app/reports" replace />} />
          <Route path="/monitoring" element={<Navigate to="/app/monitoring" replace />} />
          <Route path="/users" element={<Navigate to="/app/users" replace />} />
          <Route path="/admin-controls" element={<Navigate to="/app/admin-controls" replace />} />
          <Route path="/admin-oversight" element={<Navigate to="/app/admin-oversight" replace />} />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
