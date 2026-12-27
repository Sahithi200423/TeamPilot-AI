import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashPassword, verifyPassword } from "../src/utils/password";
import {
  generateOpaqueToken,
  hashToken,
  normalizeEmail,
  timingSafeEqualHex,
} from "../src/utils/token";
import {
  createInvitationSchema,
  inviteTokenSchema,
  loginSchema,
  registerSchema,
  strongPasswordSchema,
  uuidSchema,
} from "../src/validators/auth.validators";

describe("password utilities (Argon2id)", () => {
  it("hashes passwords with Argon2id and never returns plaintext", async () => {
    const plain = "Strong!Pass123";
    const hashA = await hashPassword(plain);
    const hashB = await hashPassword(plain);

    assert.ok(hashA.startsWith("$argon2id$"), "Expected Argon2id hash format");
    assert.notEqual(hashA, plain);
    assert.notEqual(hashA, hashB, "Expected unique random salt per hash");
  });

  it("verifies valid passwords and rejects wrong or malformed hashes", async () => {
    const plain = "Strong!Pass123";
    const hash = await hashPassword(plain);

    assert.equal(await verifyPassword(hash, plain), true);
    assert.equal(await verifyPassword(hash, "Wrong!Pass123"), false);
    assert.equal(await verifyPassword("not-a-valid-hash", plain), false);
    assert.equal(await verifyPassword(hash, ""), false);
  });

  it("rejects empty or excessively long passwords", async () => {
    await assert.rejects(() => hashPassword(""));
    await assert.rejects(() => hashPassword("A".repeat(129)));
  });
});

describe("token utilities", () => {
  it("generates unique URL-safe opaque tokens", () => {
    const t1 = generateOpaqueToken(32);
    const t2 = generateOpaqueToken(32);

    assert.notEqual(t1, t2);
    assert.match(t1, /^[A-Za-z0-9_-]+$/);
    assert.ok(t1.length >= 43, "Expected 32 random bytes base64url-encoded");
  });

  it("hashes tokens deterministically with SHA-256 hex", () => {
    const token = generateOpaqueToken();
    const h1 = hashToken(token);
    const h2 = hashToken(token);

    assert.equal(h1, h2);
    assert.equal(h1.length, 64);
    assert.match(h1, /^[0-9a-f]{64}$/);
    assert.notEqual(h1, token);
  });

  it("performs constant-time hex comparison safely", () => {
    const h1 = hashToken("token-alpha");
    const h2 = hashToken("token-beta");

    assert.equal(timingSafeEqualHex(h1, h1), true);
    assert.equal(timingSafeEqualHex(h1, h2), false);
    assert.equal(timingSafeEqualHex(h1, "short"), false);
    assert.equal(timingSafeEqualHex("zzzz", "zzzz"), false);
  });

  it("normalizes email addresses", () => {
    assert.equal(normalizeEmail("  User.Name@Example.COM  "), "user.name@example.com");
  });
});

describe("auth Zod validators", () => {
  it("accepts valid registration input and normalizes email", () => {
    const parsed = registerSchema.parse({
      email: "  Alex@Example.COM ",
      password: "Valid!Password1",
      fullName: "  Alex Rivera  ",
    });

    assert.equal(parsed.email, "alex@example.com");
    assert.equal(parsed.fullName, "Alex Rivera");
  });

  it("rejects weak passwords", () => {
    assert.equal(strongPasswordSchema.safeParse("short1!").success, false);
    assert.equal(strongPasswordSchema.safeParse("alllowercase1!").success, false);
    assert.equal(strongPasswordSchema.safeParse("ALLUPPERCASE1!").success, false);
    assert.equal(strongPasswordSchema.safeParse("NoNumberHere!").success, false);
    assert.equal(strongPasswordSchema.safeParse("NoSpecialChar1").success, false);
  });

  it("rejects unknown fields to prevent mass assignment", () => {
    const result = registerSchema.safeParse({
      email: "alex@example.com",
      password: "Valid!Password1",
      fullName: "Alex Rivera",
      role: "OWNER",
    });
    assert.equal(result.success, false);
  });

  it("normalizes login email and rejects extra fields", () => {
    const ok = loginSchema.safeParse({
      email: "User@Test.com",
      password: "any-non-empty-value",
    });
    assert.equal(ok.success, true);
    if (ok.success) {
      assert.equal(ok.data.email, "user@test.com");
    }

    const extra = loginSchema.safeParse({
      email: "user@test.com",
      password: "secret",
      isAdmin: true,
    });
    assert.equal(extra.success, false);
  });

  it("prevents inviting directly as OWNER and defaults to MEMBER", () => {
    const ok = createInvitationSchema.parse({ email: "NewUser@Example.com" });
    assert.equal(ok.email, "newuser@example.com");
    assert.equal(ok.role, "MEMBER");

    assert.equal(
      createInvitationSchema.safeParse({ email: "x@example.com", role: "OWNER" }).success,
      false,
    );
  });

  it("validates invitation tokens and UUID identifiers", () => {
    const token = generateOpaqueToken(32);
    assert.equal(inviteTokenSchema.safeParse({ token }).success, true);
    assert.equal(inviteTokenSchema.safeParse({ token: "too-short" }).success, false);
    assert.equal(inviteTokenSchema.safeParse({ token: "bad token with spaces!!" }).success, false);

    assert.equal(uuidSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success, true);
    assert.equal(uuidSchema.safeParse("not-a-uuid").success, false);
  });
});
