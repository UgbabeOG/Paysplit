import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { ClerkProvider, useAuth as useClerkAuth, useUser as useClerkUser } from "@clerk/react";
import { apiFetch } from './api.ts';

export interface AuthConfigResponse {
  authMode: 'clerk' | 'local';
  clerkPublishableKey: string | null;
  providers: {
    paystackConfigured?: boolean;
    monnifyConfigured?: boolean;
    ninjaConfigured: boolean;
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
  dateOfBirth?: string;
  emailVerified?: boolean;
}

interface AuthContextValue {
  config: AuthConfigResponse | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  user: SessionUser | null;
  profileError: string | null;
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
  const [profileUser, setProfileUser] = useState<SessionUser | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    if (!isLoaded || (isSignedIn && !clerkUser)) return;
    if (!isSignedIn || !clerkUser) {
      setProfileUser(null);
      setProfileError(null);
      setProfileLoaded(true);
      return;
    }

    setProfileLoaded(false);
    setProfileError(null);
    void getToken()
      .then((token) => {
        if (!token) throw new Error('Unable to retrieve an authentication token for profile sync.');
        return apiFetch<SessionUser>('/api/v1/me', { token });
      })
      .then((profile) => {
        if (active) setProfileUser(profile);
      })
      .catch((err) => {
        if (active) {
          setProfileUser(null);
          setProfileError(err instanceof Error ? err.message : 'Unable to load your saved profile.');
        }
      })
      .finally(() => {
        if (active) setProfileLoaded(true);
      });

    return () => {
      active = false;
    };
  }, [isLoaded, isSignedIn, clerkUser?.id, getToken]);

  const value: AuthContextValue = {
    config,
    isLoading: !isLoaded || (Boolean(isSignedIn) && !profileLoaded),
    isAuthenticated: Boolean(isSignedIn),
    user: profileUser ?? (clerkUser
      ? {
          id: clerkUser.id,
          email: clerkUser.primaryEmailAddress?.emailAddress ?? '',
          firstName: clerkUser.firstName ?? '',
          lastName: clerkUser.lastName ?? '',
        }
      : null),
    profileError,
    getAccessToken: async () => (await getToken()) ?? null,
    setSessionToken: () => undefined,
    updateSessionUser: (patch) => {
      setProfileUser((current) => ({
        id: current?.id ?? clerkUser?.id ?? '',
        email: current?.email ?? clerkUser?.primaryEmailAddress?.emailAddress ?? '',
        firstName: current?.firstName ?? clerkUser?.firstName ?? '',
        lastName: current?.lastName ?? clerkUser?.lastName ?? '',
        ...current,
        ...patch,
      }));
    },
    loginLocal: async () => {
      throw new Error('Use Clerk sign-in component');
    },
    registerLocal: async () => {
      throw new Error('Use Clerk sign-up component');
    },
    logout: async () => {
      await signOut();
      setProfileUser(null);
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
        profileError: null,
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
