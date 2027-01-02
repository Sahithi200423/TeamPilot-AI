import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import {
  buildAllowlistedMetadata,
  sanitizeActivityMetadata,
} from "../src/services/activityLog.service";
import { createRefreshSession } from "../src/services/session.service";
import { hashPassword } from "../src/utils/password";
import { assertIsolatedTestDatabase, closeTestResources } from "./helpers/testDbGuard";

interface TestUser {
  id: string;
  email: string;
  password: string;
  accessToken: string;
}

describe("Stage 8 activity logs & audit trails", () => {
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
  let inviteeA: TestUser;
  let ownerB: TestUser;

  let orgAId: string;
  let orgBId: string;
  let orgAMemberId: string;
  let orgAAdminMemberId: string;
  let capturedInviteToken = "";
  let capturedInviteId = "";

  async function makeUser(label: string): Promise<TestUser> {
    const email = `s8.${label.toLowerCase()}.${suffix}@example.com`;
    const password = `Valid!Stage8_${label}`;
    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName: `Stage8 ${label}` },
      select: { id: true, email: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage8-test-suite",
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
    inviteeA = await makeUser("inviteeA");
    ownerB = await makeUser("ownerB");

    // Create Org A via API -> triggers ORGANIZATION_CREATED
    const createARes = await fetch(`${baseUrl}/api/orgs`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: `Stage8 Org A ${suffix}` }),
    });
    assert.equal(createARes.status, 201);
    const createABody = (await createARes.json()) as { organization: { id: string } };
    orgAId = createABody.organization.id;
    createdOrgIds.push(orgAId);

    // Create Org B via API -> triggers ORGANIZATION_CREATED in Org B
    const createBRes = await fetch(`${baseUrl}/api/orgs`, {
      method: "POST",
      headers: authHeader(ownerB.accessToken),
      body: JSON.stringify({ name: `Stage8 Org B ${suffix}` }),
    });
    assert.equal(createBRes.status, 201);
    const createBBody = (await createBRes.json()) as { organization: { id: string } };
    orgBId = createBBody.organization.id;
    createdOrgIds.push(orgBId);

    const [mAdmin, mMember] = await Promise.all([
      prisma.organizationMember.create({
        data: { organizationId: orgAId, userId: adminA.id, role: "ADMIN", status: "ACTIVE" },
        select: { id: true },
      }),
      prisma.organizationMember.create({
        data: { organizationId: orgAId, userId: memberA.id, role: "MEMBER", status: "ACTIVE" },
        select: { id: true },
      }),
    ]);
    orgAAdminMemberId = mAdmin.id;
    orgAMemberId = mMember.id;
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

  it("enforces explicit per-event allowlists, recursive secret redaction, and metadata size cap", () => {
    const built = buildAllowlistedMetadata({
      action: "ORGANIZATION_UPDATED",
      entityType: "ORGANIZATION",
      entityId: orgAId,
      metadata: {
        previousName: "Old Name",
        newName: "New Name",
        // @ts-expect-error testing runtime stripping of unexpected extra fields
        currentPassword: "secret-password",
        // @ts-expect-error testing runtime stripping of unexpected extra fields
        unexpectedField: "should-be-dropped",
      },
    });
    assert.deepEqual(built, { previousName: "Old Name", newName: "New Name" });

    const redacted = sanitizeActivityMetadata({
      safeKey: "ok",
      nested: {
        passwordHash: "$argon2id$...",
        invite_token: "raw-token",
        apiKey: "key-123",
        authorization: "Bearer xyz",
        cookie: "tp_refresh_token=abc",
        keepMe: true,
      },
    });
    assert.deepEqual(redacted, { safeKey: "ok", nested: { keepMe: true } });

    const oversized = sanitizeActivityMetadata({
      blob: "x".repeat(6000),
    });
    assert.deepEqual(oversized, { truncated: true });
  });

  it("records all org, member, invitation, and ownership-transfer events once and skips no-op/failed operations", async () => {
    // 1. Update org name (real change -> logs ORGANIZATION_UPDATED)
    const renamedName = `Stage8 Org A Renamed ${suffix}`;
    const updOrg = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: renamedName }),
    });
    assert.equal(updOrg.status, 200);

    // 2. No-op org update (same name -> NO extra log!)
    const noopOrg = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: renamedName }),
    });
    assert.equal(noopOrg.status, 200);

    // 3. No-op member role update (already MEMBER -> NO extra log!)
    const noopRole = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "MEMBER" }),
      },
    );
    assert.equal(noopRole.status, 200);

    // 4. Real member role change -> MEMBER_ROLE_UPDATED
    const roleRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberId}/role`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "ADMIN" }),
      },
    );
    assert.equal(roleRes.status, 200);

    // 5. Real member status change -> MEMBER_STATUS_UPDATED (plus no-op repeat)
    const suspRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      },
    );
    assert.equal(suspRes.status, 200);

    const noopSuspRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberId}/status`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      },
    );
    assert.equal(noopSuspRes.status, 200);

    // 6. Failed operation (MEMBER tries PATCH org -> 403 -> NO log!)
    const failedRes = await fetch(`${baseUrl}/api/orgs/${orgAId}`, {
      method: "PATCH",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({ name: "Unauthorized" }),
    });
    assert.equal(failedRes.status, 403);

    // 7. Create invitation -> INVITATION_CREATED (capture raw token to assert it's NOT logged)
    const invCreate = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: inviteeA.email, role: "MEMBER" }),
    });
    assert.equal(invCreate.status, 201);
    const invCreateBody = (await invCreate.json()) as {
      invitation: { id: string };
      inviteToken: string;
    };
    capturedInviteId = invCreateBody.invitation.id;
    capturedInviteToken = invCreateBody.inviteToken;

    // 8. Accept invitation -> INVITATION_ACCEPTED
    const invAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: authHeader(inviteeA.accessToken),
      body: JSON.stringify({ token: capturedInviteToken }),
    });
    assert.equal(invAccept.status, 200);

    // 9. Create & revoke second invitation -> INVITATION_CREATED + INVITATION_REVOKED
    const inv2Create = await fetch(`${baseUrl}/api/orgs/${orgAId}/invitations`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ email: `revokable.${suffix}@example.com`, role: "MEMBER" }),
    });
    assert.equal(inv2Create.status, 201);
    const inv2Body = (await inv2Create.json()) as { invitation: { id: string } };

    const inv2Revoke = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/invitations/${inv2Body.invitation.id}`,
      {
        method: "DELETE",
        headers: authHeader(ownerA.accessToken),
      },
    );
    assert.equal(inv2Revoke.status, 200);

    // 10. Remove member -> MEMBER_REMOVED
    const remRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/members/${orgAMemberId}`,
      {
        method: "DELETE",
        headers: authHeader(ownerA.accessToken),
      },
    );
    assert.equal(remRes.status, 200);

    // 11. Transfer ownership -> OWNERSHIP_TRANSFERRED (after one failed wrong-password attempt)
    const badTransfer = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: "Wrong!Password",
      }),
    });
    assert.equal(badTransfer.status, 401);

    const goodTransfer = await fetch(`${baseUrl}/api/orgs/${orgAId}/transfer-ownership`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        targetMemberId: orgAAdminMemberId,
        currentPassword: ownerA.password,
      }),
    });
    assert.equal(goodTransfer.status, 200);

    // Fetch all Org A logs (now ownerA is ADMIN, adminA is OWNER — both can read logs!)
    const logsRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?limit=50`, {
      headers: authHeader(adminA.accessToken),
    });
    assert.equal(logsRes.status, 200);
    const rawLogsText = await logsRes.text();

    // Ensure sensitive fields, IP addresses, user agents, and raw tokens are NEVER exposed
    assert.equal(rawLogsText.includes("ipAddress"), false);
    assert.equal(rawLogsText.includes("userAgent"), false);
    assert.equal(rawLogsText.includes("passwordHash"), false);
    assert.equal(rawLogsText.includes("tokenHash"), false);
    assert.equal(rawLogsText.includes(ownerA.password), false);
    assert.equal(rawLogsText.includes(capturedInviteToken), false);

    const parsed = JSON.parse(rawLogsText) as {
      logs: Array<{ id: string; action: string; createdAt: string; organizationId: string }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };

    const actionCounts = new Map<string, number>();
    for (const entry of parsed.logs) {
      assert.equal(entry.organizationId, orgAId);
      actionCounts.set(entry.action, (actionCounts.get(entry.action) ?? 0) + 1);
    }

    assert.equal(actionCounts.get("ORGANIZATION_CREATED"), 1);
    assert.equal(actionCounts.get("ORGANIZATION_UPDATED"), 1); // no-op skipped!
    assert.equal(actionCounts.get("MEMBER_ROLE_UPDATED"), 1); // no-op skipped!
    assert.equal(actionCounts.get("MEMBER_STATUS_UPDATED"), 1); // no-op skipped!
    assert.equal(actionCounts.get("MEMBER_REMOVED"), 1);
    assert.equal(actionCounts.get("INVITATION_CREATED"), 2);
    assert.equal(actionCounts.get("INVITATION_ACCEPTED"), 1);
    assert.equal(actionCounts.get("INVITATION_REVOKED"), 1);
    assert.equal(actionCounts.get("OWNERSHIP_TRANSFERRED"), 1); // wrong password skipped!
    assert.equal(parsed.pagination.total, 10);
  });

  it("enforces RBAC, tenant isolation, deterministic pagination, filtering, and query bounds", async () => {
    // Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs`);
    assert.equal(unauth.status, 401);

    // MEMBER (inviteeA) -> 403
    const asMember = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs`, {
      headers: authHeader(inviteeA.accessToken),
    });
    assert.equal(asMember.status, 403);

    // Non-member (ownerB) -> 404
    const asOutsider = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs`, {
      headers: authHeader(ownerB.accessToken),
    });
    assert.equal(asOutsider.status, 404);

    // Tenant isolation: Org B cannot see Org A logs even when filtering by Org A entityId
    const crossFilter = await fetch(
      `${baseUrl}/api/orgs/${orgBId}/activity-logs?entityId=${capturedInviteId}`,
      { headers: authHeader(ownerB.accessToken) },
    );
    assert.equal(crossFilter.status, 200);
    const crossBody = (await crossFilter.json()) as {
      logs: unknown[];
      pagination: { total: number };
    };
    assert.equal(crossBody.logs.length, 0);
    assert.equal(crossBody.pagination.total, 0);

    // Deterministic pagination (limit=3 across 10 Org A logs)
    const p1Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?page=1&limit=3`, {
      headers: authHeader(adminA.accessToken),
    });
    const p2Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?page=2&limit=3`, {
      headers: authHeader(adminA.accessToken),
    });
    assert.equal(p1Res.status, 200);
    assert.equal(p2Res.status, 200);
    const p1 = (await p1Res.json()) as {
      logs: Array<{ id: string; createdAt: string }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };
    const p2 = (await p2Res.json()) as {
      logs: Array<{ id: string; createdAt: string }>;
    };
    assert.equal(p1.logs.length, 3);
    assert.equal(p2.logs.length, 3);
    assert.equal(p1.pagination.total, 10);
    assert.equal(p1.pagination.totalPages, 4);
    // No overlap between page 1 and page 2
    const p1Ids = new Set(p1.logs.map((l) => l.id));
    for (const row of p2.logs) {
      assert.equal(p1Ids.has(row.id), false);
    }

    // Filtering by entityType + action
    const filteredRes = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/activity-logs?entityType=INVITATION&action=INVITATION_ACCEPTED`,
      { headers: authHeader(adminA.accessToken) },
    );
    assert.equal(filteredRes.status, 200);
    const filtered = (await filteredRes.json()) as {
      logs: Array<{ action: string; entityId: string }>;
    };
    assert.equal(filtered.logs.length, 1);
    assert.equal(filtered.logs[0].entityId, capturedInviteId);

    // Reject excessively large page / limit values and unknown query keys (400)
    const hugePage = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?page=1001`, {
      headers: authHeader(adminA.accessToken),
    });
    assert.equal(hugePage.status, 400);

    const hugeLimit = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?limit=500`, {
      headers: authHeader(adminA.accessToken),
    });
    assert.equal(hugeLimit.status, 400);

    const badParam = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?organizationId=${orgBId}`, {
      headers: authHeader(adminA.accessToken),
    });
    assert.equal(badParam.status, 400);
  });
});
