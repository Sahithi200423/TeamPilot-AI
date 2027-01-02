import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import { REFRESH_COOKIE_NAME, getRefreshCookieOptions } from "../src/utils/cookies";
import { signAccessToken, verifyAccessToken } from "../src/utils/jwt";
import { hashToken } from "../src/utils/token";
import { assertIsolatedTestDatabase, closeTestResources } from "./helpers/testDbGuard";

function parseSetCookieHeader(header: string | null): {
  name: string;
  value: string;
  raw: string;
} {
  assert.ok(header, "Expected Set-Cookie header to be present");
  const firstPart = header.split(";")[0];
  const eqIdx = firstPart.indexOf("=");
  assert.ok(eqIdx > 0, "Expected key=value in Set-Cookie");
  return {
    name: firstPart.slice(0, eqIdx).trim(),
    value: firstPart.slice(eqIdx + 1).trim(),
    raw: header,
  };
}

describe("Stage 4 JWT, refresh rotation, reuse detection, CSRF & logout", () => {
  let server: Server | undefined;
  let baseUrl: string;
  let createdUserId: string | null = null;

  const uniqueSuffix = crypto.randomBytes(6).toString("hex");
  const testEmail = `stage4.${uniqueSuffix}@example.com`;
  const testPassword = "Valid!Stage4Password";
  const allowedOrigin = "http://localhost:5173";

  const csrfHeaders = (cookieValue: string): Record<string, string> => ({
    Cookie: `${REFRESH_COOKIE_NAME}=${cookieValue}`,
    Origin: allowedOrigin,
    "X-Requested-With": "TeamPilot",
  });

  before(async () => {
    await assertIsolatedTestDatabase(prisma);
    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Register isolated test user
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmail,
        password: testPassword,
        fullName: "Stage Four Tester",
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = (await regRes.json()) as { user: { id: string } };
    createdUserId = regBody.user.id;
  });

  after(async () => {
    try {
      // Clean up ONLY the isolated test user (cascades only that user's refresh_sessions)
      if (createdUserId) {
        await prisma.user.delete({ where: { id: createdUserId } });
      }
    } finally {
      await closeTestResources(prisma, server);
    }
  });

  it("verifies cookie security options and issues JWT + hashed refresh session on login", async () => {
    const opts = getRefreshCookieOptions();
    assert.equal(opts.httpOnly, true);
    assert.equal(opts.sameSite, "lax");
    assert.equal(opts.path, "/api/auth");
    assert.equal(typeof opts.secure, "boolean");

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    assert.equal(loginRes.status, 200);

    const cookie = parseSetCookieHeader(loginRes.headers.get("set-cookie"));
    assert.equal(cookie.name, REFRESH_COOKIE_NAME);
    assert.match(cookie.raw, /HttpOnly/i);
    assert.match(cookie.raw, /SameSite=Lax/i);
    assert.match(cookie.raw, /Path=\/api\/auth/i);

    const rawText = await loginRes.text();
    assert.equal(rawText.includes(cookie.value), false, "Raw refresh token must not appear in JSON body");
    assert.equal(rawText.includes("passwordHash"), false);

    const body = JSON.parse(rawText) as { accessToken: string };
    const claims = verifyAccessToken(body.accessToken);
    assert.equal(claims.sub, createdUserId);
    assert.equal(claims.type, "access");

    // Verify only SHA-256 hash is stored in DB
    const stored = await prisma.refreshSession.findUnique({
      where: { id: claims.sid },
      select: { tokenHash: true, revokedAt: true },
    });
    assert.ok(stored);
    assert.equal(stored.revokedAt, null);
    assert.equal(stored.tokenHash, hashToken(cookie.value));
    assert.notEqual(stored.tokenHash, cookie.value);

    // Valid access token works on GET /api/auth/me
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${body.accessToken}` },
    });
    assert.equal(meRes.status, 200);
    const meText = await meRes.text();
    assert.equal(meText.includes("passwordHash"), false);
  });

  it("rejects invalid and expired JWT access tokens", async () => {
    const noHeader = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(noHeader.status, 401);

    const badJwt = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: "Bearer not.a.real.jwt" },
    });
    assert.equal(badJwt.status, 401);

    const expiredToken = signAccessToken(
      createdUserId!,
      crypto.randomUUID(),
      "-10s",
    );
    const expRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.equal(expRes.status, 401);
  });

  it("enforces CSRF and Origin protection on refresh and logout", async () => {
    const noCsrfHeader = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: { Origin: allowedOrigin },
    });
    assert.equal(noCsrfHeader.status, 403);

    const badOrigin = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: "http://evil.example",
        "X-Requested-With": "TeamPilot",
      },
    });
    assert.equal(badOrigin.status, 403);

    const crossSite = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        "Sec-Fetch-Site": "cross-site",
        "X-Requested-With": "TeamPilot",
      },
    });
    assert.equal(crossSite.status, 403);
  });

  it("rotates refresh tokens, detects replay attacks, and revokes the entire family", async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const cookie1 = parseSetCookieHeader(loginRes.headers.get("set-cookie"));

    // Rotate once (valid)
    const rotRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: csrfHeaders(cookie1.value),
    });
    assert.equal(rotRes.status, 200);
    const cookie2 = parseSetCookieHeader(rotRes.headers.get("set-cookie"));
    const rotBody = (await rotRes.json()) as { accessToken: string };
    assert.notEqual(cookie2.value, cookie1.value);

    // Replay OLD rotated token #1 -> must reject AND revoke the entire family!
    const replayRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: csrfHeaders(cookie1.value),
    });
    assert.equal(replayRes.status, 401);

    // Newest refresh token #2 in the same family must now be revoked too!
    const afterReplayRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: csrfHeaders(cookie2.value),
    });
    assert.equal(afterReplayRefresh.status, 401);

    // Access token #2 tied to that revoked family's `sid` must also fail!
    const afterReplayMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${rotBody.accessToken}` },
    });
    assert.equal(afterReplayMe.status, 401);
  });

  it("allows only ONE concurrent refresh request to rotate a token", async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const cookie = parseSetCookieHeader(loginRes.headers.get("set-cookie"));

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: csrfHeaders(cookie.value),
      }),
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: csrfHeaders(cookie.value),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 401], `Expected exactly one 200 and one 401, got ${statuses}`);
  });

  it("rejects expired sessions on both refresh and protected routes", async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const cookie = parseSetCookieHeader(loginRes.headers.get("set-cookie"));
    const body = (await loginRes.json()) as { accessToken: string };
    const claims = verifyAccessToken(body.accessToken);

    // Force ONLY this test session's expiresAt into the past
    await prisma.refreshSession.update({
      where: { id: claims.sid },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${body.accessToken}` },
    });
    assert.equal(meRes.status, 401);

    const refRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: csrfHeaders(cookie.value),
    });
    assert.equal(refRes.status, 401);
  });

  it("logs out, clears cookie, and immediately revokes access token sid", async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const cookie = parseSetCookieHeader(loginRes.headers.get("set-cookie"));
    const body = (await loginRes.json()) as { accessToken: string };

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: csrfHeaders(cookie.value),
    });
    assert.equal(logoutRes.status, 200);
    const cleared = parseSetCookieHeader(logoutRes.headers.get("set-cookie"));
    assert.equal(cleared.name, REFRESH_COOKIE_NAME);
    assert.equal(cleared.value, "");
    assert.match(cleared.raw, /HttpOnly/i);

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${body.accessToken}` },
    });
    assert.equal(meAfterLogout.status, 401);

    const refreshAfterLogout = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: csrfHeaders(cookie.value),
    });
    assert.equal(refreshAfterLogout.status, 401);
  });
});
