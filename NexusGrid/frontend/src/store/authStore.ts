import { create } from 'zustand';
import type { MeResponse, MyLab, User } from '@/types';
import { authApi } from '@/lib/apiClient';
import queryClient from '@/lib/queryClient';
import { fetchCSRFToken } from '@/utils/csrf';

function clearSessionCaches() {
  queryClient.clear();
  if (typeof caches !== 'undefined') {
    caches.keys().then((keys) => keys.forEach((k) => { if (k.includes('api-cache')) void caches.delete(k); })).catch(() => undefined);
  }
}

interface AuthState {
  user: User | null;
  /** Labs the user is actively assigned to (Lab Incharge / Lab Assistant). */
  labs: MyLab[];
  isLoading: boolean;
  isInitialized: boolean;
  /** Signed out on purpose: the next person should start on Home, not on this user's page. */
  loggedOut: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  initialize: () => Promise<void>;
  /** Re-read /me (e.g. after the admin changes this account's role). */
  refresh: () => Promise<void>;
  setMe: (me: MeResponse) => void;
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  user: null,
  labs: [],
  isLoading: false,
  isInitialized: false,
  loggedOut: false,

  initialize: async () => {
    if (get().isInitialized) return;
    try {
      const { data } = await authApi.me();
      set({ user: data.user, labs: data.labs ?? [], isInitialized: true });
    } catch {
      set({ user: null, labs: [], isInitialized: true });
    }
  },

  refresh: async () => {
    try {
      const { data } = await authApi.me();
      const prev = get();
      const labsChanged = JSON.stringify(prev.labs.map((l) => l.id)) !== JSON.stringify((data.labs ?? []).map((l) => l.id));
      set({ user: data.user, labs: data.labs ?? [] });
      if ((prev.user?.role && prev.user.role !== data.user.role) || labsChanged) queryClient.clear();
    } catch (err) {
      // The account is gone or the session ended.
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401 || status === 403) {
        clearSessionCaches();
        set({ user: null, labs: [], isInitialized: true });
      }
    }
  },

  login: async (username, password) => {
    set({ isLoading: true });
    try {
      await fetchCSRFToken();
      const { data } = await authApi.login({ username, password });
      await fetchCSRFToken();
      clearSessionCaches();
      set({ user: data.user, labs: data.labs ?? [], isLoading: false, loggedOut: false });
    } catch (err) {
      set({ isLoading: false });
      throw err;
    }
  },

  logout: async () => {
    sessionStorage.removeItem('login_return_to');
    set({ loggedOut: true });
    try {
      await fetchCSRFToken();
      await authApi.logout();
    } catch {
      /* the session may already be gone (account deleted, expired): signed out either way */
    } finally {
      clearSessionCaches();
      set({ user: null, labs: [], isInitialized: true, loggedOut: true });
    }
  },

  setMe: (me) => set({ user: me.user, labs: me.labs ?? [] }),
}));

// Respond to 401 from the API interceptor (403s keep the session; see apiClient).
if (typeof window !== 'undefined') {
  window.addEventListener('auth:unauthorized', () => {
    clearSessionCaches();
    useAuthStore.setState({ user: null, labs: [], isInitialized: true });
  });
  let lastCheck = 0;
  window.addEventListener('auth:forbidden', () => {
    if (!useAuthStore.getState().user || Date.now() - lastCheck < 10_000) return;
    lastCheck = Date.now();
    void useAuthStore.getState().refresh();
  });
}
