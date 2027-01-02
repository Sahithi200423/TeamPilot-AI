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

describe("Stage 9 projects CRUD, tenant isolation, RBAC & safe archiving", () => {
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

  let orgAId: string;
  let orgBId: string;
  let orgBProjectId: string;

  async function makeUser(label: string): Promise<TestUser> {
    const email = `s9.${label.toLowerCase()}.${suffix}@example.com`;
    const passwordHash = await hashPassword("Valid!Stage9Password");
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName: `Stage9 ${label}` },
      select: { id: true, email: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage9-test-suite",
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

    const [orgA, orgB] = await Promise.all([
      prisma.organization.create({
        data: { name: `Stage9 Org A ${suffix}`, slug: `s9-a-${suffix}` },
        select: { id: true },
      }),
      prisma.organization.create({
        data: { name: `Stage9 Org B ${suffix}`, slug: `s9-b-${suffix}` },
        select: { id: true },
      }),
    ]);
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

    const bRes = await fetch(`${baseUrl}/api/orgs/${orgBId}/projects`, {
      method: "POST",
      headers: authHeader(ownerB.accessToken),
      body: JSON.stringify({ name: `Org B Secret Project ${suffix}` }),
    });
    assert.equal(bRes.status, 201);
    const bBody = (await bRes.json()) as { project: { id: string } };
    orgBProjectId = bBody.project.id;
  });

  after(async () => {
    try {
      // Clean up ONLY test records created by this suite (FK-safe order)
      if (createdOrgIds.length > 0) {
        await prisma.activityLog.deleteMany({
          where: { organizationId: { in: createdOrgIds } },
        });
        await prisma.project.deleteMany({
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

  it("enforces authentication, non-member 404, suspended 403, and strict Zod validation", async () => {
    // Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`);
    assert.equal(unauth.status, 401);

    // Non-member -> 404
    const nonMember = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      headers: authHeader(ownerB.accessToken),
    });
    assert.equal(nonMember.status, 404);

    // Suspended member -> 403
    const suspended = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      headers: authHeader(suspendedA.accessToken),
    });
    assert.equal(suspended.status, 403);

    // Mass-assignment / extra fields -> 400
    const extraBody = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        name: "Tampered Project",
        organizationId: orgBId,
        createdById: ownerB.id,
      }),
    });
    assert.equal(extraBody.status, 400);

    // Setting status = ARCHIVED via POST -> 400
    const archivedOnCreate = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "Bad Status", status: "ARCHIVED" }),
    });
    assert.equal(archivedOnCreate.status, 400);

    // Short name -> 400
    const shortName = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "A" }),
    });
    assert.equal(shortName.status, 400);

    // Invalid projectId UUID -> 400
    const badId = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/not-a-uuid`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(badId.status, 400);

    // Excessively large page / limit -> 400
    const hugePage = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?page=1001`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(hugePage.status, 400);

    const hugeLimit = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?limit=500`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(hugeLimit.status, 400);
  });

  it("allows OWNER, ADMIN, and MEMBER to create, list, view, and update projects with no-op suppression and zero leaks", async () => {
    const p1Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({
        name: "Member Created Project",
        description: "Initial description — must not leak into audit metadata",
        status: "ACTIVE",
      }),
    });
    assert.equal(p1Res.status, 201);
    const p1Text = await p1Res.text();
    assert.equal(p1Text.includes("passwordHash"), false);
    assert.equal(p1Text.includes("ipAddress"), false);
    assert.equal(p1Text.includes("userAgent"), false);
    const p1Body = JSON.parse(p1Text) as {
      project: { id: string; organizationId: string; createdById: string; status: string };
    };
    assert.equal(p1Body.project.organizationId, orgAId);
    assert.equal(p1Body.project.createdById, memberA.id);

    const p2Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(adminA.accessToken),
      body: JSON.stringify({ name: "Admin Project" }),
    });
    assert.equal(p2Res.status, 201);

    const p3Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "Owner Project", status: "ON_HOLD" }),
    });
    assert.equal(p3Res.status, 201);

    // Get by ID (MEMBER)
    const getRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${p1Body.project.id}`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(getRes.status, 200);

    // Empty PATCH body rejected (400)
    const emptyPatch = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${p1Body.project.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);

    // Setting status=ARCHIVED via PATCH rejected (400)
    const archiveViaPatch = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/projects/${p1Body.project.id}`,
      {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ status: "ARCHIVED" }),
      },
    );
    assert.equal(archiveViaPatch.status, 400);

    // No-op PATCH writes 0 PROJECT_UPDATED logs
    const noopPatch = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${p1Body.project.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({ name: "Member Created Project", status: "ACTIVE" }),
    });
    assert.equal(noopPatch.status, 200);
    const noopCount = await prisma.activityLog.count({
      where: {
        organizationId: orgAId,
        entityId: p1Body.project.id,
        action: "PROJECT_UPDATED",
      },
    });
    assert.equal(noopCount, 0);

    // Real update writes exactly 1 PROJECT_UPDATED log without full description text
    const realPatch = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${p1Body.project.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({
        name: "Renamed Project",
        description: "Updated secret-like body text",
        status: "COMPLETED",
      }),
    });
    assert.equal(realPatch.status, 200);

    const updateLogs = await prisma.activityLog.findMany({
      where: {
        organizationId: orgAId,
        entityId: p1Body.project.id,
        action: "PROJECT_UPDATED",
      },
      select: { metadata: true },
    });
    assert.equal(updateLogs.length, 1);
    const metaText = JSON.stringify(updateLogs[0].metadata);
    assert.equal(metaText.includes("Updated secret-like body text"), false);
    assert.ok(metaText.includes("Renamed Project"));
    assert.ok(metaText.includes("COMPLETED"));

    // Deterministic pagination (limit=2 across 3 projects)
    const page1Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?page=1&limit=2`, {
      headers: authHeader(memberA.accessToken),
    });
    const page2Res = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?page=2&limit=2`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(page1Res.status, 200);
    assert.equal(page2Res.status, 200);
    const page1 = (await page1Res.json()) as {
      projects: Array<{ id: string }>;
      pagination: { total: number; totalPages: number };
    };
    const page2 = (await page2Res.json()) as { projects: Array<{ id: string }> };
    assert.equal(page1.projects.length, 2);
    assert.equal(page2.projects.length, 1);
    assert.equal(page1.pagination.total, 3);
    assert.equal(page1.pagination.totalPages, 2);
  });

  it("enforces cross-tenant IDOR isolation between Org A and Org B", async () => {
    const crossGet = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${orgBProjectId}`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(crossGet.status, 404);

    const crossPatch = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${orgBProjectId}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "Cross-tenant hijack" }),
    });
    assert.equal(crossPatch.status, 404);

    const crossArchive = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/projects/${orgBProjectId}/archive`,
      {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
      },
    );
    assert.equal(crossArchive.status, 404);

    const listA = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?includeArchived=true`, {
      headers: authHeader(ownerA.accessToken),
    });
    const listAText = await listA.text();
    assert.equal(listAText.includes(orgBProjectId), false);
  });

  it("enforces archive RBAC, permanent preservation, edit lock, includeArchived filtering, and concurrent archive protection", async () => {
    const createRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "Archive Target", status: "ACTIVE" }),
    });
    assert.equal(createRes.status, 201);
    const { project } = (await createRes.json()) as { project: { id: string } };

    // MEMBER cannot archive (403)
    const asMember = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/projects/${project.id}/archive`,
      {
        method: "POST",
        headers: authHeader(memberA.accessToken),
      },
    );
    assert.equal(asMember.status, 403);

    // Concurrent archive by OWNER and ADMIN -> strictly [200, 409] and exactly 1 PROJECT_ARCHIVED log
    const [archA, archB] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${project.id}/archive`, {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
      }),
      fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${project.id}/archive`, {
        method: "POST",
        headers: authHeader(adminA.accessToken),
      }),
    ]);

    const statuses = [archA.status, archB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Expected [200, 409], got ${statuses}`);

    const archiveLogCount = await prisma.activityLog.count({
      where: {
        organizationId: orgAId,
        entityId: project.id,
        action: "PROJECT_ARCHIVED",
      },
    });
    assert.equal(archiveLogCount, 1);

    // Record still exists permanently in PostgreSQL (no hard delete)
    const dbRow = await prisma.project.findUnique({
      where: { id: project.id },
      select: { status: true, archivedAt: true },
    });
    assert.equal(dbRow?.status, "ARCHIVED");
    assert.ok(dbRow?.archivedAt !== null);

    // Archived project cannot be updated (409) or re-archived (409)
    const editArchived = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${project.id}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ name: "Edit After Archive" }),
    });
    assert.equal(editArchived.status, 409);

    const rearchive = await fetch(
      `${baseUrl}/api/orgs/${orgAId}/projects/${project.id}/archive`,
      {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
      },
    );
    assert.equal(rearchive.status, 409);

    // Hidden by default and with includeArchived=false; visible with includeArchived=true or status=ARCHIVED
    const defaultList = await (
      await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?includeArchived=false`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).text();
    assert.equal(defaultList.includes(project.id), false);

    const withArchivedList = await (
      await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?includeArchived=true`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).text();
    assert.equal(withArchivedList.includes(project.id), true);

    const statusArchivedList = await (
      await fetch(`${baseUrl}/api/orgs/${orgAId}/projects?status=ARCHIVED`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).text();
    assert.equal(statusArchivedList.includes(project.id), true);

    // Ensure audit-log API response for Org A excludes ipAddress/userAgent/passwordHash
    const logsRes = await fetch(`${baseUrl}/api/orgs/${orgAId}/activity-logs?entityType=PROJECT`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(logsRes.status, 200);
    const logsText = await logsRes.text();
    assert.equal(logsText.includes("ipAddress"), false);
    assert.equal(logsText.includes("userAgent"), false);
    assert.equal(logsText.includes("passwordHash"), false);
  });
});
