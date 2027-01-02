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
  accessToken: string;
}

describe("Stage 5 organization security, tenant isolation & RBAC", () => {
  let server: Server | undefined;
  let baseUrl: string;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let ownerA: TestUser;
  let secondOwnerA: TestUser;
  let adminA: TestUser;
  let adminA2: TestUser;
  let memberA: TestUser;
  let suspendedA: TestUser;
  let outsiderB: TestUser;

  let orgAId: string;
  let orgBId: string;
  let orgAOwnerMemberId: string;
  let orgASecondOwnerMemberId: string;
  let orgAAdminMemberId: string;
  let orgAAdmin2MemberId: string;
  let orgAMemberMemberId: string;
  let orgASuspendedMemberId: string;
  let orgBOwnerMemberId: string;

  const suffix = crypto.randomBytes(5).toString("hex");
  const authHeader = (token: string) => ({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  });

  async function makeTestUser(label: string): Promise<TestUser> {
    const email = `s5.${label}.${suffix}@example.com`;
    const passwordHash = await hashPassword("Valid!Stage5Password");
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName: `Stage5 ${label}`,
      },
      select: { id: true, email: true },
    });
    createdUserIds.push(user.id);

    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage5-test-suite",
    });
    return { id: user.id, email: user.email, accessToken: session.accessToken };
  }

  before(async () => {
    await assertIsolatedTestDatabase(prisma);
    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    ownerA = await makeTestUser("ownerA");
    secondOwnerA = await makeTestUser("secondOwnerA");
    adminA = await makeTestUser("adminA");
    adminA2 = await makeTestUser("adminA2");
    memberA = await makeTestUser("memberA");
    suspendedA = await makeTestUser("suspendedA");
    outsiderB = await makeTestUser("outsiderB");

    // Create Org A via API (tests atomic creation transaction!)
    const createARes = await fetch(`${baseUrl}/api/orgs`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: `Org Alpha ${suffix}` }),
    });
    assert.equal(createARes.status, 201);
    const createABody = (await createARes.json()) as {
      organization: { id: string };
      membership: { id: string; role: string; status: string };
    };
    orgAId = createABody.organization.id;
    orgAOwnerMemberId = createABody.membership.id;
    assert.equal(createABody.membership.role, "OWNER");
    assert.equal(createABody.membership.status, "ACTIVE");
    createdOrgIds.push(orgAId);

    // Seed remaining memberships strictly in Org A
    const [mAdmin, mAdmin2, mMember, mSusp, mOwner2] = await Promise.all([
      prisma.organizationMember.create({
        data: { organizationId: orgAId, userId: adminA.id, role: "ADMIN", status: "ACTIVE" },
        select: { id: true },
      }),
      prisma.organizationMember.create({
        data: { organizationId: orgAId, userId: adminA2.id, role: "ADMIN", status: "ACTIVE" },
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
          userId: secondOwnerA.id,
          role: "OWNER",
          status: "ACTIVE",
        },
        select: { id: true },
      }),
    ]);
    orgAAdminMemberId = mAdmin.id;
    orgAAdmin2MemberId = mAdmin2.id;
    orgAMemberMemberId = mMember.id;
    orgASuspendedMemberId = mSusp.id;
    orgASecondOwnerMemberId = mOwner2.id;

    // Create Org B via API owned by outsiderB
    const createBRes = await fetch(`${baseUrl}/api/orgs`, {
      method: "POST",
      headers: authHeader(outsiderB.accessToken),
      body: JSON.stringify({ name: `Org Beta ${suffix}` }),
    });
    assert.equal(createBRes.status, 201);
    const createBBody = (await createBRes.json()) as {
      organization: { id: string };
      membership: { id: string };
    };
    orgBId = createBBody.organization.id;
    orgBOwnerMemberId = createBBody.membership.id;
    createdOrgIds.push(orgBId);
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

  it("rejects unauthenticated requests on organization endpoints", async () => {
    const listRes = await fetch(`${baseUrl}/api/orgs`);
    assert.equal(listRes.status, 401);

    const getRes = await fetch(`${baseUrl}/api/orgs/${orgAId}`);
    assert.equal(getRes.status, 401);
  });

  it("rejects invalid orgId UUID and extra body fields (mass assignment)", async () => {
    const badUuid = await fetch(`${baseUrl}/api/orgs/not-a-uuid`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(badUuid.status, 400);

    const extraField = await fetch(`${baseUrl}/api/orgs`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        name: "Tampered Org",
        organizationId: orgBId,
        role: "OWNER",
      }),
    });
    assert.equal(extraField.status, 400);
  });

  it("allows active members to read org & members without exposing passwordHash", async () => {
    const listRes = await fetch(`${baseUrl}/api/orgs`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { organizations: Array<{ id: string }> };
    assert.equal(listBody.organizations.length, 1);
    assert.equal(listBody.organizations[0].id, orgAId);

    const getRes = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(getRes.status, 200);

    const membersRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/members`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(membersRes.status, 200);
    const membersText = await membersRes.text();
    assert.equal(membersText.includes("passwordHash"), false);
    assert.equal(membersText.includes("password_hash"), false);
    assert.equal(membersText.includes("$argon2id$"), false);
  });

  it("rejects suspended memberships and excludes suspended orgs from GET /api/orgs", async () => {
    const listRes = await fetch(`${baseUrl}/api/orgs`, {
      headers: authHeader(suspendedA.accessToken),
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { organizations: Array<{ id: string }> };
    assert.equal(listBody.organizations.length, 0);

    const getRes = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      headers: authHeader(suspendedA.accessToken),
    });
    assert.equal(getRes.status, 403);
  });

  it("returns 404 for non-members, nonexistent orgs, and cross-tenant memberId IDOR", async () => {
    // Non-member accessing Org A
    const nonMemberRes = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      headers: authHeader(outsiderB.accessToken),
    });
    assert.equal(nonMemberRes.status, 404);

    // Nonexistent organization UUID
    const missingOrgRes = await fetch(`${baseUrl}/api/orgs/${crypto.randomUUID()}`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(missingOrgRes.status, 404);

    // Inactive org should behave as 404
    const inactiveOrg = await prisma.organization.create({
      data: { name: `Inactive ${suffix}`, slug: `inactive-${suffix}`, isActive: false },
      select: { id: true },
    });
    createdOrgIds.push(inactiveOrg.id);
    await prisma.organizationMember.create({
      data: { organizationId: inactiveOrg.id, userId: ownerA.id, role: "OWNER", status: "ACTIVE" },
    });
    const inactiveRes = await fetch(`${baseUrl}/api/orgs/${inactiveOrg.id}`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(inactiveRes.status, 404);

    // Cross-tenant memberId manipulation (Org B member inside Org A URL)
    const idorStatusRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgBOwnerMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      },
    );
    assert.equal(idorStatusRes.status, 404);

    const idorDeleteRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgBOwnerMemberId}`,
      {
        method: "DELETE",
        headers: authHeader(ownerA.accessToken),
      },
    );
    assert.equal(idorDeleteRes.status, 404);
  });

  it("enforces MEMBER restrictions (cannot update settings or manage membership)", async () => {
    const patchOrg = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({ name: "Hijacked Name" }),
    });
    assert.equal(patchOrg.status, 403);

    const patchRole = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgASuspendedMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(memberA.accessToken),
        body: JSON.stringify({ role: "ADMIN" }),
      },
    );
    assert.equal(patchRole.status, 403);

    const patchStatus = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgASuspendedMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(memberA.accessToken),
        body: JSON.stringify({ status: "ACTIVE" }),
      },
    );
    assert.equal(patchStatus.status, 403);
  });

  it("enforces ADMIN boundaries (can manage MEMBER, cannot touch OWNER/ADMIN/settings)", async () => {
    // ADMIN cannot change org settings
    const patchOrg = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({ name: "Admin Rename Attempt" }),
    });
    assert.equal(patchOrg.status, 403);

    // ADMIN cannot change roles
    const patchRole = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(adminA.accessToken),
        body: JSON.stringify({ role: "ADMIN" }),
      },
    );
    assert.equal(patchRole.status, 403);

    // ADMIN cannot suspend OWNER or another ADMIN
    const suspendOwner = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAOwnerMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(adminA.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      },
    );
    assert.equal(suspendOwner.status, 403);

    const removeOtherAdmin = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAAdmin2MemberId}`,
      {
        method: "DELETE",
        headers: authHeader(adminA.accessToken),
      },
    );
    assert.equal(removeOtherAdmin.status, 403);

    // ADMIN CAN reactivate & suspend a regular MEMBER
    const reactivateMember = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgASuspendedMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(adminA.accessToken),
        body: JSON.stringify({ status: "ACTIVE" }),
      },
    );
    assert.equal(reactivateMember.status, 200);

    const suspendMember = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgASuspendedMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(adminA.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      },
    );
    assert.equal(suspendMember.status, 200);
  });

  it("allows OWNER to update settings and roles, and blocks assigning OWNER via role endpoint", async () => {
    const renameRes = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: `Org Alpha Renamed ${suffix}` }),
    });
    assert.equal(renameRes.status, 200);

    const promoteToOwner = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "OWNER" }),
      },
    );
    assert.equal(promoteToOwner.status, 400);

    const promoteToAdmin = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "ADMIN" }),
      },
    );
    assert.equal(promoteToAdmin.status, 200);

    // Revert back to MEMBER cleanly
    const demoteBack = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "MEMBER" }),
      },
    );
    assert.equal(demoteBack.status, 200);
  });

  it("blocks concurrent removal/demotion of the last active OWNERs (keeps >= 1 OWNER)", async () => {
    // Org A currently has 2 active OWNERs: ownerA and secondOwnerA.
    // Fire simultaneous requests trying to remove ownerA and demote secondOwnerA!
    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/members/${orgAOwnerMemberId}`, {
        method: "DELETE",
        headers: authHeader(secondOwnerA.accessToken),
      }),
      fetch(`${baseUrl}/api/orgs/${orgAId}/members/${orgASecondOwnerMemberId}/role`, {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "ADMIN" }),
      }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Expected [200, 409], got ${statuses}`);

    const remainingActiveOwners = await prisma.organizationMember.count({
      where: { organizationId: orgAId, role: "OWNER", status: "ACTIVE" },
    });
    assert.equal(remainingActiveOwners, 1, "Organization must retain exactly 1 active OWNER");
  });

  it("blocks demoting, suspending, or removing the sole remaining active OWNER in Org B", async () => {
    const demoteSole = await fetch(
      `${baseUrl}/api/orgs/${orgBId}/members/${orgBOwnerMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(outsiderB.accessToken),
        body: JSON.stringify({ role: "ADMIN" }),
      },
    );
    assert.equal(demoteSole.status, 409);

    const suspendSole = await fetch(
      `${baseUrl}/api/orgs/${orgBId}/members/${orgBOwnerMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(outsiderB.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      },
    );
    assert.equal(suspendSole.status, 409);

    const deleteSole = await fetch(
      `${baseUrl}/api/orgs/${orgBId}/members/${orgBOwnerMemberId}`,
      {
        method: "DELETE",
        headers: authHeader(outsiderB.accessToken),
      },
    );
    assert.equal(deleteSole.status, 409);
  });

  it("allows ADMIN to remove a regular MEMBER", async () => {
    const delRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgASuspendedMemberId}`,
      {
        method: "DELETE",
        headers: authHeader(adminA.accessToken),
      },
    );
    assert.equal(delRes.status, 200);
    assert.ok(orgAAdminMemberId); // silence unused var check
  });
});
