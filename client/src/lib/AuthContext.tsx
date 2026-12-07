import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  getStoredRefreshToken,
  getStoredToken,
  setStoredRefreshToken,
  setStoredToken,
} from "./api";
import {
  getMe,
  login as loginRequest,
  logoutRequest,
  refreshAccessToken,
} from "./endpoints";
import type { SafeUser } from "./types";

// D-33 (Dec 7, updates D-02): the access token is still a stateless
// bearer token (D-02 unchanged on that), now paired with a long-lived
// refresh token (server: lib/refreshToken.ts) that lets a session
// survive the access token expiring, without forcing a real re-login
// every time. Refresh is scheduled proactively, a bit ahead of the
// current access token's own expiry (REFRESH_LEAD_FRACTION) - a
// reactive "retry on 401" interceptor would also work, but would mean
// teaching every API call site about token refresh; a single
// self-rescheduling timer here means nothing outside this file needs
// to know refresh exists at all.
interface AuthState {
  user: SafeUser | null;
  token: string | null;
  status: "loading" | "authenticated" | "anonymous";
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Refresh at 80% of the token's remaining lifetime, not 100% - leaves
// margin for clock drift and request latency so the proactive refresh
// actually lands before the old token expires, not right at the wire.
const REFRESH_LEAD_FRACTION = 0.8;

// Reads a JWT's own `exp` claim without verifying the signature - this
// is purely for client-side UX scheduling (when to proactively
// refresh), never a security decision; the server is the only thing
// that actually verifies this token on each request. No library
// needed for this - a JWT's payload is just base64url, not encrypted.
function decodeJwtExpiresInSeconds(token: string): number | null {
  try {
    const payloadSegment = token.split(".")[1];
    if (!payloadSegment) {
      return null;
    }
    const normalized = payloadSegment.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(normalized)) as { exp?: number };
    if (!payload.exp) {
      return null;
    }
    return payload.exp - Math.floor(Date.now() / 1000);
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    token: null,
    status: "loading",
  });
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // performRefresh and scheduleRefresh each need to call the other
  // (schedule -> timer fires -> refresh -> reschedule on success) -
  // a ref breaks that cycle without making either a dependency of the
  // other's useCallback.
  const performRefreshRef = useRef<() => Promise<void>>(() =>
    Promise.resolve(),
  );

  const clearScheduledRefresh = useCallback(() => {
    if (refreshTimeoutRef.current !== null) {
      clearTimeout(refreshTimeoutRef.current);
      refreshTimeoutRef.current = null;
    }
  }, []);

  const goAnonymous = useCallback(() => {
    clearScheduledRefresh();
    setStoredToken(null);
    setStoredRefreshToken(null);
    setState({ user: null, token: null, status: "anonymous" });
  }, [clearScheduledRefresh]);

  const scheduleRefresh = useCallback(
    (expiresInSeconds: number) => {
      clearScheduledRefresh();
      const delayMs = Math.max(
        expiresInSeconds * REFRESH_LEAD_FRACTION * 1000,
        0,
      );
      refreshTimeoutRef.current = setTimeout(() => {
        void performRefreshRef.current();
      }, delayMs);
    },
    [clearScheduledRefresh],
  );

  const performRefresh = useCallback(async () => {
    const storedRefreshToken = getStoredRefreshToken();
    if (!storedRefreshToken) {
      goAnonymous();
      return;
    }
    try {
      const { token, refreshToken, expiresIn } =
        await refreshAccessToken(storedRefreshToken);
      setStoredToken(token);
      setStoredRefreshToken(refreshToken);
      setState((current) => ({ ...current, token, status: "authenticated" }));
      scheduleRefresh(expiresIn);
    } catch {
      // Refresh token expired, revoked, or reused (D-33's reuse
      // detection may have revoked every refresh token this session
      // had, not just this one) - there's no recovering from here but
      // an actual re-login.
      goAnonymous();
    }
  }, [goAnonymous, scheduleRefresh]);

  performRefreshRef.current = performRefresh;

  useEffect(() => {
    const storedToken = getStoredToken();
    if (!storedToken) {
      setState({ user: null, token: null, status: "anonymous" });
      return;
    }

    getMe(storedToken)
      .then(({ user }) => {
        setState({ user, token: storedToken, status: "authenticated" });
        const remaining = decodeJwtExpiresInSeconds(storedToken);
        scheduleRefresh(remaining && remaining > 0 ? remaining : 0);
      })
      .catch(() => {
        // The stored access token is dead (expired/invalid/deleted
        // account) - try the refresh token before giving up entirely,
        // the actual point of having one: a session that outlives one
        // access token's lifetime shouldn't force a real re-login just
        // because the tab was closed overnight.
        void performRefreshRef.current();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => clearScheduledRefresh, [clearScheduledRefresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const { user, token, refreshToken, expiresIn } = await loginRequest(
        email,
        password,
      );
      setStoredToken(token);
      setStoredRefreshToken(refreshToken);
      setState({ user, token, status: "authenticated" });
      scheduleRefresh(expiresIn);
    },
    [scheduleRefresh],
  );

  const logout = useCallback(async () => {
    const storedRefreshToken = getStoredRefreshToken();
    if (storedRefreshToken) {
      // Best-effort: the person is logged out locally regardless of
      // whether this network call succeeds - a failed revoke just
      // means that refresh token eventually expires on its own
      // instead of being revoked early, not a reason to leave the
      // local session looking logged-in.
      await logoutRequest(storedRefreshToken).catch(() => undefined);
    }
    goAnonymous();
  }, [goAnonymous]);

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, login, logout }),
    [state, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider.");
  }
  return context;
}
