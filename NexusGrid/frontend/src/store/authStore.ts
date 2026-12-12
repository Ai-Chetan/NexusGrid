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
      const prevRole = get().user?.role;
      set({ user: data.user, labs: data.labs ?? [] });
      if (prevRole && prevRole !== data.user.role) queryClient.clear();
    } catch {
      /* 401 is handled by the interceptor */
    }
  },

  login: async (username, password) => {
    set({ isLoading: true });
    try {
      await fetchCSRFToken();
      const { data } = await authApi.login({ username, password });
      await fetchCSRFToken();
      clearSessionCaches();
      set({ user: data.user, labs: data.labs ?? [], isLoading: false });
    } catch (err) {
      set({ isLoading: false });
      throw err;
    }
  },

  logout: async () => {
    try {
      await fetchCSRFToken();
      await authApi.logout();
    } finally {
      clearSessionCaches();
      set({ user: null, labs: [], isInitialized: true });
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
}
