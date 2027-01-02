import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import { assertIsolatedTestDatabase, closeTestResources } from "./helpers/testDbGuard";

describe("Stage 3 auth APIs (register & login)", () => {
  let server: Server | undefined;
  let baseUrl: string;
  let createdUserId: string | null = null;

  const uniqueSuffix = crypto.randomBytes(6).toString("hex");
  const testEmailRaw = `  Stage3.${uniqueSuffix}@Example.COM  `;
  const testEmailNormalized = `stage3.${uniqueSuffix}@example.com`;
  const testPassword = "Valid!Stage3Password";
  const testFullName = "Stage Three Tester";

  before(async () => {
    await assertIsolatedTestDatabase(prisma);
    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    try {
      // Clean up ONLY the isolated test user created by this suite
      if (createdUserId) {
        await prisma.user.delete({ where: { id: createdUserId } });
      }
    } finally {
      await closeTestResources(prisma, server);
    }
  });

  it("preserves GET /api/health", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; message: string };
    assert.equal(body.status, "ok");
    assert.equal(body.message, "Backend Connected Successfully");
  });

  it("rejects invalid email and weak password on register", async () => {
    const badEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "not-an-email",
        password: testPassword,
        fullName: testFullName,
      }),
    });
    assert.equal(badEmailRes.status, 400);

    const weakPwdRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmailNormalized,
        password: "weak",
        fullName: testFullName,
      }),
    });
    assert.equal(weakPwdRes.status, 400);

    const extraFieldRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmailNormalized,
        password: testPassword,
        fullName: testFullName,
        role: "OWNER",
      }),
    });
    assert.equal(extraFieldRes.status, 400);
  });

  it("registers a new user with Argon2id hash and never exposes passwordHash", async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmailRaw,
        password: testPassword,
        fullName: testFullName,
      }),
    });
    assert.equal(res.status, 201);

    const rawText = await res.text();
    assert.equal(rawText.includes("passwordHash"), false);
    assert.equal(rawText.includes("password_hash"), false);
    assert.equal(rawText.includes("$argon2id$"), false);
    assert.equal(rawText.includes(testPassword), false);

    const body = JSON.parse(rawText) as {
      status: string;
      user: { id: string; email: string; fullName: string; isActive: boolean };
    };
    assert.equal(body.status, "ok");
    assert.equal(body.user.email, testEmailNormalized);
    assert.equal(body.user.fullName, testFullName);
    assert.equal(body.user.isActive, true);
    createdUserId = body.user.id;

    // Verify stored hash in PostgreSQL is Argon2id (without logging it)
    const dbRow = await prisma.user.findUnique({
      where: { id: createdUserId },
      select: { passwordHash: true },
    });
    assert.ok(dbRow?.passwordHash.startsWith("$argon2id$"));
  });

  it("rejects duplicate email registration (case-insensitive)", async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmailNormalized.toUpperCase(),
        password: testPassword,
        fullName: "Duplicate Attempt",
      }),
    });
    assert.equal(res.status, 409);
  });

  it("logs in successfully, updates lastLoginAt, and never exposes passwordHash", async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmailRaw,
        password: testPassword,
      }),
    });
    assert.equal(res.status, 200);

    const rawText = await res.text();
    assert.equal(rawText.includes("passwordHash"), false);
    assert.equal(rawText.includes("password_hash"), false);
    assert.equal(rawText.includes("$argon2id$"), false);
    assert.equal(rawText.includes(testPassword), false);

    const body = JSON.parse(rawText) as {
      status: string;
      user: { id: string; email: string; lastLoginAt: string | null };
    };
    assert.equal(body.status, "ok");
    assert.equal(body.user.id, createdUserId);
    assert.equal(body.user.email, testEmailNormalized);
    assert.ok(body.user.lastLoginAt !== null);
  });

  it("returns identical generic 401 for wrong password and nonexistent email", async () => {
    const wrongPwdRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmailNormalized,
        password: "Wrong!Password999",
      }),
    });
    assert.equal(wrongPwdRes.status, 401);
    const wrongPwdBody = (await wrongPwdRes.json()) as { status: string; message: string };

    const missingEmailRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `missing-${uniqueSuffix}@example.com`,
        password: "Wrong!Password999",
      }),
    });
    assert.equal(missingEmailRes.status, 401);
    const missingBody = (await missingEmailRes.json()) as { status: string; message: string };

    assert.equal(wrongPwdBody.message, missingBody.message);
    assert.equal(wrongPwdBody.message, "Invalid email or password.");
  });
});
