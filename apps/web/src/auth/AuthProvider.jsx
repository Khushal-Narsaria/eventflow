import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshSession, onSessionChange, getAccessToken } from '../api/client.js';
import { authApi } from '../api/endpoints.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState({ status: 'loading', user: null, roles: [], memberships: [] });

  const loadMe = useCallback(async () => {
    try {
      const me = await authApi.me();
      setState({ status: 'authenticated', user: me.user, roles: me.roles, memberships: me.memberships });
    } catch {
      setState({ status: 'anonymous', user: null, roles: [], memberships: [] });
    }
  }, []);

  // Restore the session from the refresh cookie on first load.
  useEffect(() => {
    // No CSRF token stored means no prior session on this browser: skip the refresh call.
    if (!localStorage.getItem('eventflow.csrf')) {
      setState({ status: 'anonymous', user: null, roles: [], memberships: [] });
      return;
    }
    refreshSession()
      .then(loadMe)
      .catch(() => setState({ status: 'anonymous', user: null, roles: [], memberships: [] }));
  }, [loadMe]);

  useEffect(
    () =>
      onSessionChange((token) => {
        if (!token) setState({ status: 'anonymous', user: null, roles: [], memberships: [] });
      }),
    [],
  );

  const value = useMemo(
    () => ({
      ...state,
      token: getAccessToken,
      hasRole: (role) => state.roles.includes(role),
      login: async (credentials) => {
        await authApi.login(credentials);
        queryClient.clear();
        await loadMe();
      },
      signup: async (body) => {
        await authApi.register(body);
        queryClient.clear();
        await loadMe();
      },
      logout: async () => {
        await authApi.logout(localStorage.getItem('eventflow.csrf'));
        queryClient.clear();
      },
    }),
    [state, loadMe, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
