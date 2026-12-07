import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createTestUser } from "./helpers/createTestUser.js";

// Dec 7 (D-33): refresh-token rotation. Integration tests against the
// real HTTP app and a real database - the actual thing worth proving
// here is the rotation/reuse-detection *behavior*, not just that the
// endpoints exist, so these exercise the full login -> refresh ->
// refresh-again sequence rather than mocking any of it.
describe("Refresh token rotation", () => {
  const app = createApp();
  const runId = Date.now();
  const email = `refresh-test-${runId}@example.com`;
  const password = "correct horse battery staple";

  beforeAll(async () => {
    await createTestUser({ email, displayName: "Refresh Test User", password });
  });

  afterAll(async () => {
    await prisma.refreshToken.deleteMany({
      where: { user: { email: { contains: "refresh-test-" } } },
    });
    await prisma.user.deleteMany({ where: { email: { contains: "refresh-test-" } } });
    await prisma.$disconnect();
  });

  it("login returns a refresh token and expiresIn alongside the access token", async () => {
    const response = await request(app).post("/api/v1/auth/login").send({ email, password });

    expect(response.status).toBe(200);
    expect(typeof response.body.token).toBe("string");
    expect(typeof response.body.refreshToken).toBe("string");
    expect(response.body.refreshToken).not.toBe(response.body.token);
    expect(typeof response.body.expiresIn).toBe("number");
    expect(response.body.expiresIn).toBeGreaterThan(0);
  });

  it("exchanges a valid refresh token for a new working access token", async () => {
    const login = await request(app).post("/api/v1/auth/login").send({ email, password });
    const firstRefreshToken = login.body.refreshToken as string;

    const refreshed = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: firstRefreshToken });

    expect(refreshed.status).toBe(200);
    expect(typeof refreshed.body.token).toBe("string");
    // Not asserting this token differs from login's: a JWT has no
    // random nonce, so signing the same payload with the same expiry
    // in the same wall-clock second is deterministic and can
    // legitimately produce an identical string. What actually matters
    // is that it's a real, currently-working token - proved below.

    // Prove the new access token is actually valid, not just shaped
    // right - a real protected request with it.
    const me = await request(app)
      .get("/api/v1/me")
      .set("Authorization", `Bearer ${refreshed.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
  });

  it("rotation is single-use - the token just exchanged no longer works", async () => {
    const login = await request(app).post("/api/v1/auth/login").send({ email, password });
    const firstRefreshToken = login.body.refreshToken as string;

    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: firstRefreshToken });

    const reused = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: firstRefreshToken });

    expect(reused.status).toBe(401);
  });

  it("reuse detection: presenting an already-rotated token revokes the session's other, still-current token too", async () => {
    const login = await request(app).post("/api/v1/auth/login").send({ email, password });
    const tokenA = login.body.refreshToken as string;

    const firstRotation = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: tokenA });
    const tokenB = firstRotation.body.refreshToken as string;

    // tokenA is now revoked (consumed by the rotation above). Present
    // it again - the dishonest-replay case - which should respond 401
    // *and* burn tokenB too, not just this one request.
    const replay = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: tokenA });
    expect(replay.status).toBe(401);

    const tokenBAfterReplay = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: tokenB });
    expect(tokenBAfterReplay.status).toBe(401);
  });

  it("rejects an unknown/garbage refresh token", async () => {
    const response = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: "not-a-real-token" });

    expect(response.status).toBe(401);
  });

  it("rejects a missing refreshToken with a validation error", async () => {
    const response = await request(app).post("/api/v1/auth/refresh").send({});

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("POST /api/v1/auth/logout", () => {
  const app = createApp();
  const runId = Date.now();
  const email = `logout-test-${runId}@example.com`;
  const password = "correct horse battery staple";

  beforeAll(async () => {
    await createTestUser({ email, displayName: "Logout Test User", password });
  });

  afterAll(async () => {
    await prisma.refreshToken.deleteMany({
      where: { user: { email: { contains: "logout-test-" } } },
    });
    await prisma.user.deleteMany({ where: { email: { contains: "logout-test-" } } });
    await prisma.$disconnect();
  });

  it("revokes the refresh token - it can't be used to refresh afterward", async () => {
    const login = await request(app).post("/api/v1/auth/login").send({ email, password });
    const refreshToken = login.body.refreshToken as string;

    const logout = await request(app).post("/api/v1/auth/logout").send({ refreshToken });
    expect(logout.status).toBe(204);

    const afterLogout = await request(app).post("/api/v1/auth/refresh").send({ refreshToken });
    expect(afterLogout.status).toBe(401);
  });

  it("is idempotent - logging out with an unknown/already-revoked token still succeeds", async () => {
    const response = await request(app)
      .post("/api/v1/auth/logout")
      .send({ refreshToken: "never-issued-token" });

    expect(response.status).toBe(204);
  });
});
