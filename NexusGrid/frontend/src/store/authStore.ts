import { create } from 'zustand';
import type { User } from '@/types';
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
  isLoading: boolean;
  isInitialized: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, email: string, password: string, confirmPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  initialize: () => Promise<void>;
  updateUser: (user: User) => void;
}

export const useAuthStore = create<AuthState>()(
  (set, get) => ({
    user: null,
    isLoading: false,
    isInitialized: false,

    initialize: async () => {
      if (get().isInitialized) return;
      try {
        const { data } = await authApi.me();
        set({ user: data.user, isInitialized: true });
      } catch {
        set({ user: null, isInitialized: true });
      }
    },

    login: async (username, password) => {
      set({ isLoading: true });
      try {
        await fetchCSRFToken();

        const { data } = await authApi.login({ username, password });

        await fetchCSRFToken();

        set({ user: data.user, isLoading: false });
      } catch (err) {
        set({ isLoading: false });
        throw err;
      }
    },

    register: async () => {
      // Direct registration is closed server-side; use the OTP signup flow.
      throw new Error('Registration requires email verification. Please use the signup OTP flow.');
    },

    logout: async () => {
      try {
        await fetchCSRFToken();
        await authApi.logout();
      } finally {
        clearSessionCaches();
        set({ user: null, isInitialized: true });
      }
    },

    updateUser: (user: User) => {
      set({ user });
    },
  })
);

// Respond to 401 from the API interceptor (403s keep the session; see apiClient).
if (typeof window !== 'undefined') {
  window.addEventListener('auth:unauthorized', () => {
    clearSessionCaches();
    useAuthStore.setState({ user: null, isInitialized: true });
  });
}
