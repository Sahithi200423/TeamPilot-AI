import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import { createRefreshSession } from "../src/services/session.service";
import { hashPassword } from "../src/utils/password";
import { generateOpaqueToken, hashToken } from "../src/utils/token";
import { assertIsolatedTestDatabase, closeTestResources } from "./helpers/testDbGuard";

interface TestUser {
  id: string;
  email: string;
  accessToken: string;
}

describe("Stage 6 organization invitations", () => {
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
  let ownerB: TestUser;
  let invitee1: TestUser;
  let invitee2: TestUser;
  let invitee3: TestUser;

  let orgAId: string;
  let orgBId: string;

  async function makeUser(label: string): Promise<TestUser> {
    const email = `s6.${label}.${suffix}@example.com`;
    const passwordHash = await hashPassword("Valid!Stage6Password");
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName: `Stage6 ${label}` },
      select: { id: true, email: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage6-test-suite",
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

    ownerA = await makeUser("ownerA");
    adminA = await makeUser("adminA");
    memberA = await makeUser("memberA");
    suspendedA = await makeUser("suspendedA");
    ownerB = await makeUser("ownerB");
    invitee1 = await makeUser("invitee1");
    invitee2 = await makeUser("invitee2");
    invitee3 = await makeUser("invitee3");

    const orgA = await prisma.organization.create({
      data: { name: `Stage6 Org A ${suffix}`, slug: `s6-a-${suffix}` },
      select: { id: true },
    });
    const orgB = await prisma.organization.create({
      data: { name: `Stage6 Org B ${suffix}`, slug: `s6-b-${suffix}` },
      select: { id: true },
    });
    orgAId = orgA.id;
    orgBId = orgB.id;
    createdOrgIds.push(orgAId, orgBId);

    await prisma.organizationMember.createMany({
      data: [
        { organizationId: orgAId, userId: ownerA.id, role: "OWNER", status: "ACTIVE" },
        { organizationId: orgAId, userId: adminA.id, role: "ADMIN", status: "ACTIVE" },
        { organizationId: orgAId, userId: memberA.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgAId, userId: suspendedA.id, role: "MEMBER", status: "SUSPENDED" },
        { organizationId: orgBId, userId: ownerB.id, role: "OWNER", status: "ACTIVE" },
      ],
    });
  });

  after(async () => {
    try {
      // Clean up ONLY test records created by this suite (FK-safe order)
      if (createdOrgIds.length > 0) {
        await prisma.activityLog.deleteMany({
          where: { organizationId: { in: createdOrgIds } },
        });
        await prisma.invitation.deleteMany({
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

  it("allows OWNER to create MEMBER & ADMIN invites, stores only tokenHash, and hides tokenHash on list", async () => {
    const memberInviteRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: invitee1.email.toUpperCase(), role: "MEMBER" }),
    });
    assert.equal(memberInviteRes.status, 201);
    const memberInviteText = await memberInviteRes.text();
    assert.equal(memberInviteText.includes("tokenHash"), false);
    assert.equal(memberInviteText.includes("token_hash"), false);

    const memberInviteBody = JSON.parse(memberInviteText) as {
      invitation: { id: string; email: string; role: string; status: string };
      inviteToken: string;
    };
    assert.equal(memberInviteBody.invitation.email, invitee1.email);
    assert.equal(memberInviteBody.invitation.role, "MEMBER");
    assert.equal(memberInviteBody.invitation.status, "PENDING");

    // Verify DB stores SHA-256 hash only, never raw token
    const stored = await prisma.invitation.findUnique({
      where: { id: memberInviteBody.invitation.id },
      select: { tokenHash: true },
    });
    assert.ok(stored);
    assert.equal(stored.tokenHash, hashToken(memberInviteBody.inviteToken));
    assert.notEqual(stored.tokenHash, memberInviteBody.inviteToken);

    // OWNER can also invite ADMIN
    const adminInviteRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: invitee2.email, role: "ADMIN" }),
    });
    assert.equal(adminInviteRes.status, 201);

    // Duplicate pending invite with different casing must return 409 (partial unique index!)
    const dupRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: `  ${invitee1.email.toUpperCase()}  `, role: "MEMBER" }),
    });
    assert.equal(dupRes.status, 409);

    // List hides tokenHash and raw tokens
    const listRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.equal(listText.includes("tokenHash"), false);
    assert.equal(listText.includes("token_hash"), false);
    assert.equal(listText.includes(memberInviteBody.inviteToken), false);
    assert.equal(listText.includes("passwordHash"), false);
  });

  it("enforces RBAC on creating, listing, and revoking invitations", async () => {
    // ADMIN can invite MEMBER
    const adminOk = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({ email: `new.member.${suffix}@example.com`, role: "MEMBER" }),
    });
    assert.equal(adminOk.status, 201);

    // ADMIN cannot invite ADMIN
    const adminEscalate = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({ email: `blocked.admin.${suffix}@example.com`, role: "ADMIN" }),
    });
    assert.equal(adminEscalate.status, 403);

    // Cannot invite OWNER or pass extra fields
    const ownerRoleInvite = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: `bad.owner.${suffix}@example.com`, role: "OWNER" }),
    });
    assert.equal(ownerRoleInvite.status, 400);

    // MEMBER & non-member blocked from list/create
    const memberList = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(memberList.status, 403);

    const outsiderList = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      headers: authHeader(ownerB.accessToken),
    });
    assert.equal(outsiderList.status, 404);

    // Already-active member cannot be invited
    const activeMemberInvite = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: memberA.email, role: "MEMBER" }),
    });
    assert.equal(activeMemberInvite.status, 409);

    // ADMIN cannot revoke an ADMIN invitation
    const adminInviteRow = await prisma.invitation.findFirstOrThrow({
      where: { organizationId: orgAId, email: invitee2.email, status: "PENDING" },
      select: { id: true },
    });
    const adminRevokeAdmin = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/invitations/${adminInviteRow.id}`,
      {
        method: "DELETE",
        headers: authHeader(adminA.accessToken),
      },
    );
    assert.equal(adminRevokeAdmin.status, 403);

    // Cross-tenant revoke returns 404
    const crossTenantRevoke = await fetch(
      `${baseUrl}/api/orgs/${orgBId}/invitations/${adminInviteRow.id}`,
      {
        method: "DELETE",
        headers: authHeader(ownerB.accessToken),
      },
    );
    assert.equal(crossTenantRevoke.status, 404);
  });

  it("revokes pending invites and allows re-inviting after REVOKED or EXPIRED", async () => {
    const revokableToken = generateOpaqueToken(32);
    const revokableRow = await prisma.invitation.create({
      data: {
        organizationId: orgAId,
        email: `reinvite.${suffix}@example.com`,
        role: "MEMBER",
        tokenHash: hashToken(revokableToken),
        status: "PENDING",
        invitedById: ownerA.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      select: { id: true },
    });

    const revokeRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/invitations/${revokableRow.id}`,
      {
        method: "DELETE",
        headers: authHeader(adminA.accessToken),
      },
    );
    assert.equal(revokeRes.status, 200);

    // Re-inviting after REVOKED succeeds!
    const reinviteRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: `reinvite.${suffix}@example.com`, role: "MEMBER" }),
    });
    assert.equal(reinviteRes.status, 201);

    // Expired PENDING invite is lazily marked EXPIRED when re-inviting same email
    const expiredEmail = `expired.reinvite.${suffix}@example.com`;
    const expiredToken = generateOpaqueToken(32);
    const expiredRow = await prisma.invitation.create({
      data: {
        organizationId: orgAId,
        email: expiredEmail,
        role: "MEMBER",
        tokenHash: hashToken(expiredToken),
        status: "PENDING",
        invitedById: ownerA.id,
        expiresAt: new Date(Date.now() - 60_000),
      },
      select: { id: true },
    });

    const afterExpiredRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: expiredEmail, role: "MEMBER" }),
    });
    assert.equal(afterExpiredRes.status, 201);

    const updatedOld = await prisma.invitation.findUnique({
      where: { id: expiredRow.id },
      select: { status: true },
    });
    assert.equal(updatedOld?.status, "EXPIRED");
  });

  it("rejects wrong-email, expired, revoked, and suspended-member invitation acceptances", async () => {
    // 1. Wrong email user cannot accept invitee1's invitation
    const rawWrong = generateOpaqueToken(32);
    await prisma.invitation.create({
      data: {
        organizationId: orgAId,
        email: invitee3.email,
        role: "MEMBER",
        tokenHash: hashToken(rawWrong),
        status: "PENDING",
        invitedById: ownerA.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const wrongEmailRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: authHeader(invitee1.accessToken),
      body: JSON.stringify({ token: rawWrong }),
    });
    assert.equal(wrongEmailRes.status, 403);

    // 2. Expired invite returns 410 and persists EXPIRED
    const rawExpired = generateOpaqueToken(32);
    const expiredRow = await prisma.invitation.create({
      data: {
        organizationId: orgBId,
        email: invitee3.email,
        role: "MEMBER",
        tokenHash: hashToken(rawExpired),
        status: "PENDING",
        invitedById: ownerB.id,
        expiresAt: new Date(Date.now() - 60_000),
      },
      select: { id: true },
    });
    const expRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: authHeader(invitee3.accessToken),
      body: JSON.stringify({ token: rawExpired }),
    });
    assert.equal(expRes.status, 410);
    const expDb = await prisma.invitation.findUnique({
      where: { id: expiredRow.id },
      select: { status: true },
    });
    assert.equal(expDb?.status, "EXPIRED");

    // 3. Revoked invite returns 410
    const rawRevoked = generateOpaqueToken(32);
    await prisma.invitation.create({
      data: {
        organizationId: orgBId,
        email: invitee3.email,
        role: "MEMBER",
        tokenHash: hashToken(rawRevoked),
        status: "REVOKED",
        invitedById: ownerB.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const revRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: authHeader(invitee3.accessToken),
      body: JSON.stringify({ token: rawRevoked }),
    });
    assert.equal(revRes.status, 410);

    // 4. Suspended member cannot bypass suspension via invitation
    const rawSusp = generateOpaqueToken(32);
    await prisma.invitation.create({
      data: {
        organizationId: orgAId,
        email: suspendedA.email,
        role: "MEMBER",
        tokenHash: hashToken(rawSusp),
        status: "PENDING",
        invitedById: ownerA.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const suspRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: authHeader(suspendedA.accessToken),
      body: JSON.stringify({ token: rawSusp }),
    });
    assert.equal(suspRes.status, 403);
  });

  it("handles concurrent double-accept atomically (exactly one 200 and one 409)", async () => {
    const rawToken = generateOpaqueToken(32);
    const invRow = await prisma.invitation.create({
      data: {
        organizationId: orgBId,
        email: invitee1.email,
        role: "ADMIN",
        tokenHash: hashToken(rawToken),
        status: "PENDING",
        invitedById: ownerB.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      select: { id: true },
    });

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/invitations/accept`, {
        method: "POST",
        headers: authHeader(invitee1.accessToken),
        body: JSON.stringify({ token: rawToken }),
      }),
      fetch(`${baseUrl}/api/invitations/accept`, {
        method: "POST",
        headers: authHeader(invitee1.accessToken),
        body: JSON.stringify({ token: rawToken }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Expected [200, 409], got ${statuses}`);

    const updatedInv = await prisma.invitation.findUnique({
      where: { id: invRow.id },
      select: { status: true, acceptedById: true, acceptedAt: true },
    });
    assert.equal(updatedInv?.status, "ACCEPTED");
    assert.equal(updatedInv?.acceptedById, invitee1.id);
    assert.ok(updatedInv?.acceptedAt);

    const memberCount = await prisma.organizationMember.count({
      where: { organizationId: orgBId, userId: invitee1.id },
    });
    assert.equal(memberCount, 1);

    const createdMember = await prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: orgBId, userId: invitee1.id } },
      select: { role: true, status: true },
    });
    assert.equal(createdMember?.role, "ADMIN");
    assert.equal(createdMember?.status, "ACTIVE");

    // Accepting again sequentially must return 409
    const replayRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: authHeader(invitee1.accessToken),
      body: JSON.stringify({ token: rawToken }),
    });
    assert.equal(replayRes.status, 409);
  });
});
