import { randomBytes, createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { env } from "../config/env.js";
import { AppError } from "./AppError.js";

// Dec 7 (D-33): the server-tracked half of refresh-token rotation. The
// raw token is a high-entropy opaque random value (not a JWT - nothing
// about it needs to be self-verifying, it only ever gets looked up
// against this table), returned to the client exactly once, at
// issue/rotation time. Only its hash is ever persisted.
const RAW_TOKEN_BYTES = 32;

function generateRawToken(): string {
  return randomBytes(RAW_TOKEN_BYTES).toString("hex");
}

function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function expiryDate(): Date {
  const ms = env.REFRESH_TOKEN_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000;
  return new Date(Date.now() + ms);
}

// Same deliberately uninformative error on every rejection path (no
// such token, expired, already-revoked/reused) as login's identical
// wrong-password/unknown-email message (AUTH-07) - whichever of those
// it actually was isn't something a caller holding an invalid token
// needs distinguished for them.
const INVALID_REFRESH_TOKEN_MESSAGE = "Invalid or expired refresh token.";

// Called once at login - the only place a refresh token is issued
// without also rotating an existing one.
export async function issueRefreshToken(userId: string): Promise<string> {
  const rawToken = generateRawToken();
  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: hashToken(rawToken),
      expiresAt: expiryDate(),
    },
  });
  return rawToken;
}

// POST /api/v1/auth/refresh - the one call this whole mechanism exists
// for: trade a refresh token for a new access token, and (rotation) a
// new refresh token in the same motion. The presented token is revoked
// as part of this, not left valid - a refresh token is single-use.
//
// Reuse detection is the actual security property "rotation" buys
// over a single long-lived refresh token: if a *revoked* token is
// presented again, the only way that happens honestly is a client
// retrying a request whose response it never saw - indistinguishable,
// from the server's side, from an attacker replaying a token they
// stole before the legitimate rotation happened. Since it can't tell
// those apart, it treats it as the latter: every refresh token this
// user currently holds gets revoked, forcing a real re-login
// everywhere, not just failing this one request.
export async function rotateRefreshToken(
  rawToken: string,
): Promise<{ userId: string; rawToken: string }> {
  const existing = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
  });

  if (!existing) {
    throw AppError.unauthorized(INVALID_REFRESH_TOKEN_MESSAGE);
  }

  if (existing.revokedAt) {
    await revokeAllRefreshTokensForUser(existing.userId);
    throw AppError.unauthorized(INVALID_REFRESH_TOKEN_MESSAGE);
  }

  if (existing.expiresAt.getTime() < Date.now()) {
    throw AppError.unauthorized(INVALID_REFRESH_TOKEN_MESSAGE);
  }

  const newRawToken = generateRawToken();

  // One transaction: there's no window where the old token is revoked
  // but the new one doesn't exist yet (or vice versa) - same atomicity
  // reasoning as every other paired write in this codebase (D-11, D-20).
  await prisma.$transaction(async (tx) => {
    const created = await tx.refreshToken.create({
      data: {
        userId: existing.userId,
        tokenHash: hashToken(newRawToken),
        expiresAt: expiryDate(),
      },
    });
    await tx.refreshToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date(), replacedByTokenId: created.id },
    });
  });

  return { userId: existing.userId, rawToken: newRawToken };
}

// POST /api/v1/auth/logout - genuinely revokes this one session's
// refresh token server-side, closing the gap D-02 originally flagged
// ("no server-side logout"): the still-valid access token the client
// is holding will keep working until it naturally expires (it's
// stateless, there's nothing to revoke there without a separate
// blocklist this project doesn't have), but the session can no longer
// silently renew itself past that point. Logout is idempotent - an
// already-invalid or unknown token is a silent no-op, not an error,
// same reasoning as removing a project member being 404 but logout
// itself never needing to tell a caller "that wasn't valid anyway."
export async function revokeRefreshToken(rawToken: string): Promise<void> {
  try {
    await prisma.refreshToken.update({
      where: { tokenHash: hashToken(rawToken) },
      data: { revokedAt: new Date() },
    });
  } catch (err) {
    // P2025 = no row matched the `where` (unknown/already-gone token) -
    // exactly the "idempotent no-op" case above. Anything else (a real
    // DB error) should still surface, not be swallowed alongside it.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return;
    }
    throw err;
  }
}

export async function revokeAllRefreshTokensForUser(userId: string): Promise<void> {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
