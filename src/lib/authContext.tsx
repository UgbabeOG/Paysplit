import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { ClerkProvider, useAuth as useClerkAuth, useUser as useClerkUser } from '@clerk/clerk-react';
import { apiFetch } from './api.ts';

export interface AuthConfigResponse {
  authMode: 'clerk' | 'local';
  clerkPublishableKey: string | null;
  providers: {
    paystackConfigured: boolean;
    dojahConfigured: boolean;
    resendConfigured: boolean;
    databaseMode: 'postgres' | 'pglite';
  };
}

export interface SessionUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone?: string;
  country?: string;
  emailVerified?: boolean;
}

interface AuthContextValue {
  config: AuthConfigResponse | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  user: SessionUser | null;
  getAccessToken: () => Promise<string | null>;
  setSessionToken: (token: string) => void;
  updateSessionUser: (patch: Partial<SessionUser>) => void;
  loginLocal: (email: string, password: string) => Promise<void>;
  registerLocal: (input: {
    email: string;
    password: string;
    confirmPassword?: string;
    firstName: string;
    lastName: string;
    phone?: string;
    country?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function ClerkAuthBridge({
  config,
  children,
}: {
  config: AuthConfigResponse;
  children: React.ReactNode;
}) {
  const { isLoaded, isSignedIn, getToken, signOut } = useClerkAuth();
  const { user: clerkUser } = useClerkUser();

  const value: AuthContextValue = {
    config,
    isLoading: !isLoaded,
    isAuthenticated: Boolean(isSignedIn),
    user: clerkUser
      ? {
          id: clerkUser.id,
          email: clerkUser.primaryEmailAddress?.emailAddress ?? '',
          firstName: clerkUser.firstName ?? '',
          lastName: clerkUser.lastName ?? '',
        }
      : null,
    getAccessToken: async () => (await getToken()) ?? null,
    setSessionToken: () => undefined,
    updateSessionUser: () => undefined,
    loginLocal: async () => {
      throw new Error('Use Clerk sign-in component');
    },
    registerLocal: async () => {
      throw new Error('Use Clerk sign-up component');
    },
    logout: async () => {
      await signOut();
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function LocalAuthBridge({
  config,
  children,
}: {
  config: AuthConfigResponse;
  children: React.ReactNode;
}) {
  // Token kept strictly in React memory per security guidelines (never localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);

  const getAccessToken = useCallback(async () => token, [token]);

  const setSessionToken = useCallback((nextToken: string) => {
    setToken(nextToken);
  }, []);

  const updateSessionUser = useCallback((patch: Partial<SessionUser>) => {
    setUser((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const loginLocal = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<{ token: string; user: SessionUser }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setToken(res.token);
    setUser(res.user);
  }, []);

  const registerLocal = useCallback(
    async (input: {
      email: string;
      password: string;
      confirmPassword?: string;
      firstName: string;
      lastName: string;
      phone?: string;
      country?: string;
    }) => {
      const res = await apiFetch<{ token: string; user: SessionUser }>('/api/v1/auth/register', {
        method: 'POST',
        body: input,
      });
      setToken(res.token);
      setUser(res.user);
    },
    [],
  );

  const logout = useCallback(async () => {
    if (token) {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', token }).catch(() => undefined);
    }
    setToken(null);
    setUser(null);
  }, [token]);

  return (
    <AuthContext.Provider
      value={{
        config,
        isLoading: false,
        isAuthenticated: Boolean(token && user),
        user,
        getAccessToken,
        setSessionToken,
        updateSessionUser,
        loginLocal,
        registerLocal,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function PaySplitAuthProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<AuthConfigResponse | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<AuthConfigResponse>('/api/v1/auth/config')
      .then(setConfig)
      .catch((err) => setConfigError(err instanceof Error ? err.message : 'Unable to reach PaySplit API'));
  }, []);

  if (configError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-app p-6">
        <div className="max-w-md w-full bg-surface border border-line rounded-xl p-6 text-center">
          <h1 className="text-lg font-semibold text-ink">Connection Error</h1>
          <p className="mt-2 text-sm text-ink-2">{configError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 px-4 py-2 text-sm font-medium text-on-brand bg-brand-solid rounded-lg hover:bg-brand-solid-hover"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-app">
        <div className="text-sm text-ink-3">Loading PaySplit...</div>
      </div>
    );
  }

  if (config.authMode === 'clerk' && config.clerkPublishableKey) {
    return (
      <ClerkProvider publishableKey={config.clerkPublishableKey}>
        <ClerkAuthBridge config={config}>{children}</ClerkAuthBridge>
      </ClerkProvider>
    );
  }

  return <LocalAuthBridge config={config}>{children}</LocalAuthBridge>;
}

export function usePaySplitAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('usePaySplitAuth must be used inside PaySplitAuthProvider');
  return ctx;
}
