import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AuthProvider, useAuth } from "./AuthContext";
import type { SafeUser } from "./types";

// Oct 7 ("fill in missing tests"): this is the one piece of client
// session logic with zero coverage until now - how a stored token is
// (or isn't) trusted on load, what login/logout actually do to both
// state and localStorage. Mocks the module boundaries (./api's token
// storage, ./endpoints' HTTP calls), same approach as useBoard.test.ts
// - nothing *inside* AuthContext itself is faked.
//
// Dec 7 (D-33): extended for refresh-token rotation - the stored
// refresh token, the refresh/logout HTTP calls, and the proactive
// refresh scheduling all get the same real-behavior treatment.
vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    getStoredToken: vi.fn(),
    setStoredToken: vi.fn(),
    getStoredRefreshToken: vi.fn(),
    setStoredRefreshToken: vi.fn(),
  };
});
vi.mock("./endpoints", () => ({
  getMe: vi.fn(),
  login: vi.fn(),
  refreshAccessToken: vi.fn(),
  logoutRequest: vi.fn(),
}));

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

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

const USER: SafeUser = {
  id: "u1",
  email: "person@example.com",
  displayName: "Person",
  role: "MEMBER",
  createdAt: "",
};

// A real JWT *shape* (three base64url segments) so
// AuthContext's decodeJwtExpiresInSeconds can read an `exp` claim back
// out of it - the header and signature contents don't matter, this is
// never verified client-side, only decoded for scheduling purposes.
function fakeToken(expiresInSeconds: number): string {
  const header = btoa(JSON.stringify({ alg: "none", typ: "JWT" }));
  const payload = btoa(
    JSON.stringify({
      sub: "u1",
      exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
    }),
  );
  return `${header}.${payload}.fake-signature`;
}

describe("AuthContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Most tests don't care about the refresh token specifically - a
    // bare null keeps the fallback-to-refresh path from firing
    // unintentionally in tests that aren't about it.
    vi.mocked(getStoredRefreshToken).mockReturnValue(null);
  });

  it("goes straight to anonymous when there's no stored token", async () => {
    vi.mocked(getStoredToken).mockReturnValue(null);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(getMe).not.toHaveBeenCalled();
  });

  it("trusts a stored token only after GET /me confirms it, not blindly", async () => {
    const token = fakeToken(900);
    vi.mocked(getStoredToken).mockReturnValue(token);
    vi.mocked(getMe).mockResolvedValue({ user: USER });

    const { result } = renderHook(() => useAuth(), { wrapper });

    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    expect(result.current.user).toEqual(USER);
    expect(result.current.token).toBe(token);
    expect(getMe).toHaveBeenCalledWith(token);
  });

  it("falls back to the refresh token when GET /me rejects the stored access token", async () => {
    const newToken = fakeToken(900);
    vi.mocked(getStoredToken).mockReturnValue("stale-token");
    vi.mocked(getMe).mockRejectedValue(new Error("unauthorized"));
    vi.mocked(getStoredRefreshToken).mockReturnValue("stored-refresh-token");
    vi.mocked(refreshAccessToken).mockResolvedValue({
      token: newToken,
      refreshToken: "new-refresh-token",
      expiresIn: 900,
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    // The whole point of having a refresh token: a dead access token
    // alone doesn't bounce the person to the login screen.
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    expect(refreshAccessToken).toHaveBeenCalledWith("stored-refresh-token");
    expect(setStoredToken).toHaveBeenCalledWith(newToken);
    expect(setStoredRefreshToken).toHaveBeenCalledWith("new-refresh-token");
  });

  it("discards everything when GET /me rejects and there's no refresh token to fall back on", async () => {
    vi.mocked(getStoredToken).mockReturnValue("stale-token");
    vi.mocked(getMe).mockRejectedValue(new Error("unauthorized"));
    vi.mocked(getStoredRefreshToken).mockReturnValue(null);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.user).toBeNull();
    // The bad token is actively cleared, not just ignored - otherwise
    // the next load would try (and fail) the exact same dead token.
    expect(setStoredToken).toHaveBeenCalledWith(null);
  });

  it("discards everything when the refresh token itself is rejected too (expired/revoked/reused)", async () => {
    vi.mocked(getStoredToken).mockReturnValue("stale-token");
    vi.mocked(getMe).mockRejectedValue(new Error("unauthorized"));
    vi.mocked(getStoredRefreshToken).mockReturnValue("dead-refresh-token");
    vi.mocked(refreshAccessToken).mockRejectedValue(
      new Error("invalid refresh token"),
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(setStoredToken).toHaveBeenCalledWith(null);
    expect(setStoredRefreshToken).toHaveBeenCalledWith(null);
  });

  it("login() stores both tokens and becomes authenticated", async () => {
    vi.mocked(getStoredToken).mockReturnValue(null);
    vi.mocked(loginRequest).mockResolvedValue({
      user: USER,
      token: "fresh-token",
      refreshToken: "fresh-refresh-token",
      expiresIn: 900,
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));

    await act(async () => {
      await result.current.login("person@example.com", "hunter2");
    });

    expect(loginRequest).toHaveBeenCalledWith("person@example.com", "hunter2");
    expect(setStoredToken).toHaveBeenCalledWith("fresh-token");
    expect(setStoredRefreshToken).toHaveBeenCalledWith("fresh-refresh-token");
    expect(result.current.status).toBe("authenticated");
    expect(result.current.user).toEqual(USER);
  });

  it("logout() revokes the refresh token server-side, then clears local state", async () => {
    vi.mocked(getStoredToken).mockReturnValue(fakeToken(900));
    vi.mocked(getMe).mockResolvedValue({ user: USER });
    vi.mocked(getStoredRefreshToken).mockReturnValue("current-refresh-token");
    vi.mocked(logoutRequest).mockResolvedValue(null);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    await act(async () => {
      await result.current.logout();
    });

    expect(logoutRequest).toHaveBeenCalledWith("current-refresh-token");
    expect(setStoredToken).toHaveBeenCalledWith(null);
    expect(setStoredRefreshToken).toHaveBeenCalledWith(null);
    expect(result.current.status).toBe("anonymous");
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
  });

  it("logout() still clears local state even if revoking the refresh token fails", async () => {
    vi.mocked(getStoredToken).mockReturnValue(fakeToken(900));
    vi.mocked(getMe).mockResolvedValue({ user: USER });
    vi.mocked(getStoredRefreshToken).mockReturnValue("current-refresh-token");
    vi.mocked(logoutRequest).mockRejectedValue(new Error("network error"));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.status).toBe("anonymous");
  });

  it("proactively refreshes before the access token expires - no 401 ever has to happen", async () => {
    // Real (short) timers rather than fake ones - simpler and more
    // robust than reconciling fake timers with Testing Library's own
    // internal polling, at the cost of this test taking a couple
    // hundred real milliseconds.
    vi.mocked(getStoredToken).mockReturnValue(null);
    vi.mocked(loginRequest).mockResolvedValue({
      user: USER,
      token: fakeToken(0.1),
      refreshToken: "refresh-token-1",
      expiresIn: 0.1,
    });
    // The mocked getStoredToken/getStoredRefreshToken pair aren't
    // backed by real storage, so login() storing "refresh-token-1"
    // doesn't make a later getStoredRefreshToken() read return it on
    // its own - this simulates that round trip explicitly.
    vi.mocked(getStoredRefreshToken).mockReturnValue("refresh-token-1");
    vi.mocked(refreshAccessToken).mockResolvedValue({
      token: fakeToken(0.1),
      refreshToken: "refresh-token-2",
      expiresIn: 0.1,
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));

    await act(async () => {
      await result.current.login("person@example.com", "hunter2");
    });
    expect(refreshAccessToken).not.toHaveBeenCalled();

    // Scheduled at 80% of 100ms = 80ms ahead - wait comfortably past that.
    await waitFor(
      () => expect(refreshAccessToken).toHaveBeenCalledWith("refresh-token-1"),
      {
        timeout: 1000,
      },
    );
    expect(setStoredRefreshToken).toHaveBeenCalledWith("refresh-token-2");
  });

  it("throws when used outside an AuthProvider", () => {
    // Suppress the expected console.error React logs for this one
    // deliberately-uncaught-render-error test.
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useAuth())).toThrow(
      "useAuth must be used within an AuthProvider.",
    );
    consoleSpy.mockRestore();
  });
});
