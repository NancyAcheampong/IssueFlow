import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

// D-02 (updated Dec 7 - see D-33): refresh-token rotation
// (lib/refreshToken.ts) is the "optional future extension" this
// comment used to defer - now built. This file is still only the
// stateless access-token half; nothing here changes.
//
// Payload is deliberately minimal - just the user id (`sub`, the
// standard JWT claim name for "subject"). Nothing else goes in here on
// purpose: a name or email embedded in the token would go stale the
// moment a user edits their profile, since the token itself can't be
// updated after issuing. Anything route handlers need beyond the id,
// they look up fresh from the database.
export interface AccessTokenPayload {
  sub: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, {
    // JWT_EXPIRES_IN is developer-controlled config (from .env), not
    // user input - the cast is safe here even though @types/jsonwebtoken
    // wants a narrower literal type than plain `string`.
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, env.JWT_SECRET) as AccessTokenPayload;
}

// Dec 7: lets the client schedule its own proactive refresh (see
// client/src/lib/AuthContext.tsx) without having to parse JWT_EXPIRES_IN
// strings itself - decoding the token Jwt already signed and reading
// its own `exp` claim back is more robust than re-deriving the same
// number a second way, and it's correct regardless of what format
// JWT_EXPIRES_IN happens to be in ("1d", "15m", a bare number of
// seconds, ...). `jwt.decode` (not `verify`) is fine here - this token
// was just signed by this same process, there's nothing to verify.
export function getAccessTokenExpiresInSeconds(token: string): number {
  const decoded = jwt.decode(token) as { exp?: number } | null;
  if (!decoded?.exp) {
    throw new Error("Signed access token is missing an exp claim.");
  }
  return decoded.exp - Math.floor(Date.now() / 1000);
}
