import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import { createRefreshSession } from "../src/services/session.service";
import { hashPassword } from "../src/utils/password";
import { assertIsolatedTestDatabase, closeTestResources } from "./helpers/testDbGuard";

interface TestUser {
  id: string;
  email: string;
  password: string;
  accessToken: string;
}

describe("Stage 7 explicit organization OWNER transfer", () => {
  let server: Server | undefined;
  let baseUrl: string;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const suffix = crypto.randomBytes(5).toString("hex");

  const authHeader = (token: string) => ({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  });

  let ownerA: TestUser;
  let adminA: TestUser;
  let memberA: TestUser;
  let suspendedA: TestUser;
  let inactiveTargetA: TestUser;
  let coOwnerB: TestUser;
  let ownerB: TestUser;
  let memberB: TestUser;
  let raceOwner: TestUser;
  let raceTarget1: TestUser;
  let raceTarget2: TestUser;

  let orgAId: string;
  let orgBId: string;
  let orgRaceId: string;

  let orgAOwnerMemberId: string;
  let orgAAdminMemberId: string;
  let orgAMemberMemberId: string;
  let orgASuspendedMemberId: string;
  let orgAInactiveMemberId: string;
  let orgBMemberMemberId: string;
  let orgBCoOwnerMemberId: string;
  let raceTarget1MemberId: string;
  let raceTarget2MemberId: string;

  async function makeUser(label: string, isActive = true): Promise<TestUser> {
    const email = `s7.${label.toLowerCase()}.${suffix}@example.com`;
    const password = `Valid!Stage7_${label}`;
    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName: `Stage7 ${label}`, isActive },
      select: { id: true, email: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage7-test-suite",
    });
    return { id: user.id, email: user.email, password, accessToken: session.accessToken };
  }

  before(async () => {
    await assertIsolatedTestDatabase(prisma);
    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    ownerA = await makeUser("ownerA");
    adminA = await makeUser("adminA");
    memberA = await makeUser("memberA");
    suspendedA = await makeUser("suspendedA");
    inactiveTargetA = await makeUser("inactiveTargetA", false);
    ownerB = await makeUser("ownerB");
    coOwnerB = await makeUser("coOwnerB");
    memberB = await makeUser("memberB");
    raceOwner = await makeUser("raceOwner");
    raceTarget1 = await makeUser("raceTarget1");
    raceTarget2 = await makeUser("raceTarget2");

    const orgA = await prisma.organization.create({
      data: { name: `Stage7 Org A ${suffix}`, slug: `s7-a-${suffix}` },
      select: { id: true },
    });
    const orgB = await prisma.organization.create({
      data: { name: `Stage7 Org B ${suffix}`, slug: `s7-b-${suffix}` },
      select: { id: true },
    });
    const orgRace = await prisma.organization.create({
      data: { name: `Stage7 Org Race ${suffix}`, slug: `s7-race-${suffix}` },
      select: { id: true },
    });
    orgAId = orgA.id;
    orgBId = orgB.id;
    orgRaceId = orgRace.id;
    createdOrgIds.push(orgAId, orgBId, orgRaceId);

    const [mOwnerA, mAdminA, mMemberA, mSuspA, mInactiveA, , mCoOwnerB, mMemberB, , mRT1, mRT2] =
      await Promise.all([
        prisma.organizationMember.create({
          data: { organizationId: orgAId, userId: ownerA.id, role: "OWNER", status: "ACTIVE" },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: { organizationId: orgAId, userId: adminA.id, role: "ADMIN", status: "ACTIVE" },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: { organizationId: orgAId, userId: memberA.id, role: "MEMBER", status: "ACTIVE" },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: {
            organizationId: orgAId,
            userId: suspendedA.id,
            role: "MEMBER",
            status: "SUSPENDED",
          },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: {
            organizationId: orgAId,
            userId: inactiveTargetA.id,
            role: "MEMBER",
            status: "ACTIVE",
          },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: { organizationId: orgBId, userId: ownerB.id, role: "OWNER", status: "ACTIVE" },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: { organizationId: orgBId, userId: coOwnerB.id, role: "OWNER", status: "ACTIVE" },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: { organizationId: orgBId, userId: memberB.id, role: "MEMBER", status: "ACTIVE" },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: {
            organizationId: orgRaceId,
            userId: raceOwner.id,
            role: "OWNER",
            status: "ACTIVE",
          },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: {
            organizationId: orgRaceId,
            userId: raceTarget1.id,
            role: "ADMIN",
            status: "ACTIVE",
          },
          select: { id: true },
        }),
        prisma.organizationMember.create({
          data: {
            organizationId: orgRaceId,
            userId: raceTarget2.id,
            role: "MEMBER",
            status: "ACTIVE",
          },
          select: { id: true },
        }),
      ]);

    orgAOwnerMemberId = mOwnerA.id;
    orgAAdminMemberId = mAdminA.id;
    orgAMemberMemberId = mMemberA.id;
    orgASuspendedMemberId = mSuspA.id;
    orgAInactiveMemberId = mInactiveA.id;
    orgBCoOwnerMemberId = mCoOwnerB.id;
    orgBMemberMemberId = mMemberB.id;
    raceTarget1MemberId = mRT1.id;
    raceTarget2MemberId = mRT2.id;
  });

  after(async () => {
    try {
      // Clean up ONLY test records created by this suite (FK-safe order)
      if (createdOrgIds.length > 0) {
        await prisma.activityLog.deleteMany({
          where: { organizationId: { in: createdOrgIds } },
        });
        await prisma.organizationMember.deleteMany({
          where: { organizationId: { in: createdOrgIds } },
        });
        await prisma.organization.deleteMany({
          where: { id: { in: createdOrgIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
    } finally {
      await closeTestResources(prisma, server);
    }
  });

  it("enforces authentication, OWNER-only RBAC, and strict validation", async () => {
    // Unauthenticated
    const unauth = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(unauth.status, 401);

    // ADMIN rejected (403)
    const asAdmin = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAMemberMemberId,
        currentPassword: adminA.password,
      }),
    });
    assert.equal(asAdmin.status, 403);

    // MEMBER rejected (403)
    const asMember = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: memberA.password,
      }),
    });
    assert.equal(asMember.status, 403);

    // Non-member rejected (404)
    const asOutsider = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerB.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: ownerB.password,
      }),
    });
    assert.equal(asOutsider.status, 404);

    // Extra field rejected (400 mass assignment protection)
    const extraField = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: ownerA.password,
        organizationId: orgBId,
      }),
    });
    assert.equal(extraField.status, 400);
  });

  it("rejects wrong password with generic 401 without modifying ownership or logs", async () => {
    const res = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: "Wrong!Password999",
      }),
    });
    assert.equal(res.status, 401);
    const body = (await res.json()) as { message: string };
    assert.equal(body.message, "Invalid password.");

    const logCount = await prisma.activityLog.count({
      where: { organizationId: orgAId, action: "OWNERSHIP_TRANSFERRED" },
    });
    assert.equal(logCount, 0);
  });

  it("rejects cross-tenant, self, suspended, inactive-user, and existing-OWNER targets", async () => {
    // Cross-tenant targetMemberId (Org B member inside Org A URL) -> 404
    const crossTenant = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgBMemberMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(crossTenant.status, 404);

    // Self-transfer -> 400
    const selfTransfer = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAOwnerMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(selfTransfer.status, 400);

    // Suspended target -> 409
    const suspendedTarget = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgASuspendedMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(suspendedTarget.status, 409);

    // Inactive user account target -> 409
    const inactiveTarget = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAInactiveMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(inactiveTarget.status, 409);

    // Target is already an OWNER -> 409
    const existingOwnerTarget = await fetch(`${baseUrl}/api/orgs/${orgBId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerB.accessToken),
      body: JSON.stringify({
        targetMemberId: orgBCoOwnerMemberId,
        currentPassword: ownerB.password,
      }),
    });
    assert.equal(existingOwnerTarget.status, 409);
  });

  it("atomically transfers ownership, writes exactly one OWNERSHIP_TRANSFERRED log, and updates permissions", async () => {
    // 1. ownerA -> adminA (default previousOwnerRole = ADMIN)
    const res1 = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(res1.status, 200);
    const rawText1 = await res1.text();
    assert.equal(rawText1.includes(ownerA.password), false);
    assert.equal(rawText1.includes("passwordHash"), false);
    assert.equal(rawText1.includes("$argon2id$"), false);

    const body1 = JSON.parse(rawText1) as {
      previousOwner: { role: string };
      newOwner: { role: string };
    };
    assert.equal(body1.previousOwner.role, "ADMIN");
    assert.equal(body1.newOwner.role, "OWNER");

    // Previous owner can no longer update org settings (403); new owner can (200)
    const oldOwnerPatch = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "Should Fail" }),
    });
    assert.equal(oldOwnerPatch.status, 403);

    const newOwnerPatch = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({ name: `Stage7 Org A Updated ${suffix}` }),
    });
    assert.equal(newOwnerPatch.status, 200);

    // Verify exactly one OWNERSHIP_TRANSFERRED entry created after the first successful transfer
    const logs = await prisma.activityLog.findMany({
      where: { organizationId: orgAId, action: "OWNERSHIP_TRANSFERRED" },
      select: { actorId: true, actorType: true, entityType: true, entityId: true, metadata: true },
    });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].actorId, ownerA.id);
    assert.equal(logs[0].actorType, "USER");
    assert.equal(logs[0].entityType, "ORGANIZATION");
    assert.equal(logs[0].entityId, orgAId);
    const metaStr = JSON.stringify(logs[0].metadata);
    assert.equal(metaStr.includes(ownerA.password), false);

    // 2. New owner (adminA) -> memberA with explicit previousOwnerRole = MEMBER
    const res2 = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAMemberMemberId,
        previousOwnerRole: "MEMBER",
        currentPassword: adminA.password,
      }),
    });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as {
      previousOwner: { role: string };
      newOwner: { role: string };
    };
    assert.equal(body2.previousOwner.role, "MEMBER");
    assert.equal(body2.newOwner.role, "OWNER");
  });

  it("serializes concurrent transfers from the same OWNER (exactly one 200 and one 403)", async () => {
    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgRaceId}/transfer-ownership`, {
        method: "POST",
        headers: authHeader(raceOwner.accessToken),
        body: JSON.stringify({
          targetMemberId: raceTarget1MemberId,
          currentPassword: raceOwner.password,
        }),
      }),
      fetch(`${baseUrl}/api/orgs/${orgRaceId}/transfer-ownership`, {
        method: "POST",
        headers: authHeader(raceOwner.accessToken),
        body: JSON.stringify({
          targetMemberId: raceTarget2MemberId,
          currentPassword: raceOwner.password,
        }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 403], `Expected [200, 403], got ${statuses}`);

    const activeOwners = await prisma.organizationMember.count({
      where: { organizationId: orgRaceId, role: "OWNER", status: "ACTIVE" },
    });
    assert.equal(activeOwners, 1, "Organization must retain exactly 1 active OWNER");

    const raceLogs = await prisma.activityLog.count({
      where: { organizationId: orgRaceId, action: "OWNERSHIP_TRANSFERRED" },
    });
    assert.equal(raceLogs, 1, "Exactly one OWNERSHIP_TRANSFERRED log must be written");
  });
});
