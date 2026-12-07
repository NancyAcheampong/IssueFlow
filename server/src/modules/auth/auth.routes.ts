import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler.js";
import { getAccessTokenExpiresInSeconds, signAccessToken } from "../../lib/jwt.js";
import {
  issueRefreshToken,
  revokeRefreshToken,
  rotateRefreshToken,
} from "../../lib/refreshToken.js";
import { authRateLimit } from "../../middleware/authRateLimit.js";
import { loginSchema, refreshTokenSchema } from "./auth.schemas.js";
import { verifyCredentials } from "./auth.service.js";

export const authRouter = Router();

// POST /api/v1/auth/signup removed (Oct 12) - IssueFlow is an internal
// workplace tool, not a public sign-up-yourself product. Account
// creation moved to POST /api/v1/admin/users (modules/admin), which
// only an ADMIN can call. The seeded admin account (lib/seedAdmin.ts)
// provisions every other account from there.

// POST /api/v1/auth/login - AUTH-02. Verifies credentials, then issues
// both tokens as part of the response body (not a cookie) - the
// spec's guiding principle is to keep the API clean for a future mobile
// client, and a bearer token in an Authorization header works the same
// way for a browser and a mobile app, where cookies don't travel as
// naturally. Rate-limited (Oct 6 security review) - the actual
// password-guessing surface. `expiresIn` (seconds) lets the client
// schedule its own proactive refresh (D-33) instead of guessing at
// JWT_EXPIRES_IN.
authRouter.post(
  "/login",
  authRateLimit,
  asyncHandler(async (req, res) => {
    const input = loginSchema.parse(req.body);
    const user = await verifyCredentials(input.email, input.password);
    const token = signAccessToken({ sub: user.id });
    const refreshToken = await issueRefreshToken(user.id);
    res
      .status(200)
      .json({ user, token, refreshToken, expiresIn: getAccessTokenExpiresInSeconds(token) });
  }),
);

// POST /api/v1/auth/refresh - D-33. Trades a refresh token for a new
// access token *and* a new refresh token (rotation - the presented one
// is revoked as part of this, single-use). Rate-limited same as login:
// an opaque random token isn't guessable, but this is still the kind
// of endpoint worth rate-limiting on general principle (D-27).
authRouter.post(
  "/refresh",
  authRateLimit,
  asyncHandler(async (req, res) => {
    const input = refreshTokenSchema.parse(req.body);
    const { userId, rawToken } = await rotateRefreshToken(input.refreshToken);
    const token = signAccessToken({ sub: userId });
    res
      .status(200)
      .json({ token, refreshToken: rawToken, expiresIn: getAccessTokenExpiresInSeconds(token) });
  }),
);

// POST /api/v1/auth/logout - D-33. Revokes this session's refresh
// token server-side (closing the "no server-side logout" gap D-02
// originally flagged) - the access token the client already holds
// stays valid until it naturally expires (nothing to revoke there
// without a separate blocklist), but the session can't silently renew
// itself past that point anymore. Not rate-limited - logging out isn't
// a guessing attack surface the way creating/refreshing a session is.
authRouter.post(
  "/logout",
  asyncHandler(async (req, res) => {
    const input = refreshTokenSchema.parse(req.body);
    await revokeRefreshToken(input.refreshToken);
    res.status(204).send();
  }),
);
