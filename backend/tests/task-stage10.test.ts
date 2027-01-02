import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import { createRefreshSession } from "../src/services/session.service";
import { hashPassword } from "../src/utils/password";

interface TestUser {
  id: string;
  email: string;
  accessToken: string;
}

describe("Stage 10 tasks CRUD, tenant isolation, RBAC, concurrency & audit logs", () => {
  let server: Server;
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
  let inactiveUserA: TestUser;
  let tempMemberA: TestUser;
  let ownerB: TestUser;

  let orgAId: string;
  let orgBId: string;
  let projectA1Id: string;
  let projectA2Id: string;
  let projectAArchivedId: string;
  let projectBId: string;
  let tempMemberRowId: string;

  const tasksUrl = (orgId: string, projectId: string) =>
    `${baseUrl}/api/orgs/${orgId}/projects/${projectId}/tasks`;

  async function makeUser(label: string, isActive = true): Promise<TestUser> {
    const email = `s10.${label.toLowerCase()}.${suffix}@example.com`;
    const passwordHash = await hashPassword("Valid!Stage10Password");
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName: `Stage10 ${label}`, isActive },
      select: { id: true, email: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage10-test-suite",
    });
    return { id: user.id, email: user.email, accessToken: session.accessToken };
  }

  before(async () => {
    // FAIL-CLOSED SAFETY GUARD: refuse to run against anything except teampil_ot_ai_test
    const info = await prisma.$queryRaw<Array<{ db: string; addr: string | null }>>`
      SELECT current_database() AS db, inet_server_addr()::text AS addr
    `;
    assert.equal(
      info[0]?.db,
      "teampil_ot_ai_test",
      `FAIL-CLOSED: Stage 10 tests must run only against teampil_ot_ai_test (got ${info[0]?.db}).`,
    );

    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    ownerA = await makeUser("ownerA");
    adminA = await makeUser("adminA");
    memberA = await makeUser("memberA");
    suspendedA = await makeUser("suspendedA");
    inactiveUserA = await makeUser("inactiveUserA", false);
    tempMemberA = await makeUser("tempMemberA");
    ownerB = await makeUser("ownerB");

    const [orgA, orgB] = await Promise.all([
      prisma.organization.create({
        data: { name: `Stage10 Org A ${suffix}`, slug: `s10-a-${suffix}` },
        select: { id: true },
      }),
      prisma.organization.create({
        data: { name: `Stage10 Org B ${suffix}`, slug: `s10-b-${suffix}` },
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
        { organizationId: orgAId, userId: inactiveUserA.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgBId, userId: ownerB.id, role: "OWNER", status: "ACTIVE" },
      ],
    });

    const tempMember = await prisma.organizationMember.create({
      data: { organizationId: orgAId, userId: tempMemberA.id, role: "MEMBER", status: "ACTIVE" },
      select: { id: true },
    });
    tempMemberRowId = tempMember.id;

    const [pA1, pA2, pAArch, pB] = await Promise.all([
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: `Project A1 ${suffix}`,
          status: "ACTIVE",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: `Project A2 ${suffix}`,
          status: "ACTIVE",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: `Project Archived ${suffix}`,
          status: "ARCHIVED",
          archivedAt: new Date(),
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgBId,
          name: `Project B1 ${suffix}`,
          status: "ACTIVE",
          createdById: ownerB.id,
        },
        select: { id: true },
      }),
    ]);

    projectA1Id = pA1.id;
    projectA2Id = pA2.id;
    projectAArchivedId = pAArch.id;
    projectBId = pB.id;
  });

  after(async () => {
    try {
      // Clean up ONLY test records created by this suite (FK-safe order)
      if (createdOrgIds.length > 0) {
        await prisma.activityLog.deleteMany({
          where: { organizationId: { in: createdOrgIds } },
        });
        await prisma.task.deleteMany({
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
      await prisma.$disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("enforces auth, suspended/non-member checks, cross-tenant/cross-project isolation, and archived project mutation blocks", async () => {
    // Unauthenticated -> 401
    const unauth = await fetch(tasksUrl(orgAId, projectA1Id));
    assert.equal(unauth.status, 401);

    // Non-member -> 404
    const nonMember = await fetch(tasksUrl(orgAId, projectA1Id), {
      headers: authHeader(ownerB.accessToken),
    });
    assert.equal(nonMember.status, 404);

    // Suspended member -> 403
    const suspended = await fetch(tasksUrl(orgAId, projectA1Id), {
      headers: authHeader(suspendedA.accessToken),
    });
    assert.equal(suspended.status, 403);

    // Cross-org projectId -> 404
    const crossProject = await fetch(tasksUrl(orgAId, projectBId), {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(crossProject.status, 404);

    // Archived project blocks POST (409) while allowing read-only GET (200)
    const createUnderArchived = await fetch(tasksUrl(orgAId, projectAArchivedId), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ title: "Should fail under archived project" }),
    });
    assert.equal(createUnderArchived.status, 409);

    const readUnderArchived = await fetch(tasksUrl(orgAId, projectAArchivedId), {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(readUnderArchived.status, 200);
  });

  it("validates inputs strictly and rejects protected fields, invalid assignees, and bad date ranges", async () => {
    // Missing title -> 400
    assert.equal(
      (
        await fetch(tasksUrl(orgAId, projectA1Id), {
          method: "POST",
          headers: authHeader(memberA.accessToken),
          body: JSON.stringify({ description: "no title" }),
        })
      ).status,
      400,
    );

    // Protected / unknown fields -> 400
    assert.equal(
      (
        await fetch(tasksUrl(orgAId, projectA1Id), {
          method: "POST",
          headers: authHeader(memberA.accessToken),
          body: JSON.stringify({
            title: "Protected field tamper",
            organizationId: orgBId,
            projectId: projectBId,
            createdById: ownerB.id,
            archivedAt: new Date().toISOString(),
          }),
        })
      ).status,
      400,
    );

    // Invalid status, priority, dueDate, negative position, overflow position -> 400
    for (const payload of [
      { title: "Bad Status", status: "ARCHIVED" },
      { title: "Bad Priority", priority: "CRITICAL" },
      { title: "Bad Date", dueDate: "not-a-date" },
      { title: "Negative Pos", position: -1 },
      { title: "Overflow Pos", position: 2_147_483_648 },
    ]) {
      const res = await fetch(tasksUrl(orgAId, projectA1Id), {
        method: "POST",
        headers: authHeader(memberA.accessToken),
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400);
    }

    // Cross-org, suspended, inactive, and nonexistent assignees -> 400
    for (const badAssigneeId of [
      ownerB.id,
      suspendedA.id,
      inactiveUserA.id,
      crypto.randomUUID(),
    ]) {
      const res = await fetch(tasksUrl(orgAId, projectA1Id), {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ title: "Bad Assignee Task", assigneeId: badAssigneeId }),
      });
      assert.equal(res.status, 400);
    }

    // Invalid dueAfter > dueBefore and oversized pagination -> 400
    const badRange = await fetch(
      `${tasksUrl(orgAId, projectA1Id)}?dueAfter=2027-06-01T00:00:00Z&dueBefore=2027-05-01T00:00:00Z`,
      { headers: authHeader(memberA.accessToken) },
    );
    assert.equal(badRange.status, 400);

    const hugePage = await fetch(`${tasksUrl(orgAId, projectA1Id)}?page=1001`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(hugePage.status, 400);

    const hugeLimit = await fetch(`${tasksUrl(orgAId, projectA1Id)}?limit=500`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(hugeLimit.status, 400);
  });

  it("supports create (single TASK_CREATED log, DONE sets completedAt), update, assign/unassign, status reopen, no-op suppression, and audit privacy", async () => {
    const dueIso = "2027-03-15T12:00:00.000Z";
    const createRes = await fetch(tasksUrl(orgAId, projectA1Id), {
      method: "POST",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({
        title: "Build Dashboard API",
        description: "SECRET_DESCRIPTION_TEXT_DO_NOT_LOG",
        status: "DONE",
        priority: "HIGH",
        assigneeId: adminA.id,
        dueDate: dueIso,
        position: 5,
      }),
    });
    assert.equal(createRes.status, 201);
    const rawCreate = await createRes.text();
    assert.equal(rawCreate.includes("passwordHash"), false);
    assert.equal(rawCreate.includes("ipAddress"), false);
    assert.equal(rawCreate.includes("userAgent"), false);

    const { task } = JSON.parse(rawCreate) as {
      task: {
        id: string;
        status: string;
        priority: string;
        assigneeId: string | null;
        completedAt: string | null;
        archivedAt: string | null;
        position: number;
      };
    };
    assert.equal(task.status, "DONE");
    assert.equal(task.priority, "HIGH");
    assert.equal(task.assigneeId, adminA.id);
    assert.ok(task.completedAt !== null, "Creating with DONE must set completedAt");
    assert.equal(task.archivedAt, null);
    assert.equal(task.position, 5);

    // Only TASK_CREATED emitted on creation (no duplicate TASK_ASSIGNED)
    const createLogs = await prisma.activityLog.findMany({
      where: { organizationId: orgAId, entityId: task.id },
      select: { action: true, metadata: true },
    });
    assert.equal(createLogs.length, 1);
    assert.equal(createLogs[0].action, "TASK_CREATED");
    assert.equal(JSON.stringify(createLogs[0].metadata).includes("SECRET_DESCRIPTION"), false);

    // Empty PATCH -> 400
    assert.equal(
      (
        await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
          method: "PATCH",
          headers: authHeader(memberA.accessToken),
          body: JSON.stringify({}),
        })
      ).status,
      400,
    );

    // Unrelated update preserves completedAt & emits only TASK_UPDATED (no description text!)
    const prevCompletedAt = task.completedAt;
    const updRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({
        title: "Build Dashboard API v2",
        description: "UPDATED_SECRET_DESC",
      }),
    });
    assert.equal(updRes.status, 200);
    const updBody = (await updRes.json()) as { task: { completedAt: string | null } };
    assert.equal(updBody.task.completedAt, prevCompletedAt);

    // No-op PATCH writes 0 new logs
    const countBeforeNoop = await prisma.activityLog.count({
      where: { organizationId: orgAId, entityId: task.id },
    });
    const noopRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({ title: "Build Dashboard API v2", status: "DONE" }),
    });
    assert.equal(noopRes.status, 200);
    assert.equal(
      await prisma.activityLog.count({
        where: { organizationId: orgAId, entityId: task.id },
      }),
      countBeforeNoop,
    );

    // Reopen DONE -> IN_PROGRESS clears completedAt & emits TASK_STATUS_CHANGED
    const reopenRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({ status: "IN_PROGRESS" }),
    });
    assert.equal(reopenRes.status, 200);
    const reopenBody = (await reopenRes.json()) as {
      task: { status: string; completedAt: string | null };
    };
    assert.equal(reopenBody.task.status, "IN_PROGRESS");
    assert.equal(reopenBody.task.completedAt, null);

    // Reassign -> TASK_ASSIGNED, Unassign -> TASK_UNASSIGNED, clear dueDate/description
    const reassignRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ assigneeId: memberA.id }),
    });
    assert.equal(reassignRes.status, 200);

    const unassignRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
      method: "PATCH",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ assigneeId: null, dueDate: null, description: null }),
    });
    assert.equal(unassignRes.status, 200);
    const unassignBody = (await unassignRes.json()) as {
      task: { assigneeId: string | null; dueDate: string | null; description: string | null };
    };
    assert.equal(unassignBody.task.assigneeId, null);
    assert.equal(unassignBody.task.dueDate, null);
    assert.equal(unassignBody.task.description, null);

    // Verify exact log sequence & zero description leaks
    const allLogs = await prisma.activityLog.findMany({
      where: { organizationId: orgAId, entityId: task.id },
      select: { action: true, metadata: true },
    });
    const actions = allLogs.map((l) => l.action).sort();
    assert.deepEqual(actions, [
      "TASK_ASSIGNED",
      "TASK_CREATED",
      "TASK_STATUS_CHANGED",
      "TASK_UNASSIGNED",
      "TASK_UPDATED",
      "TASK_UPDATED",
    ]);
    for (const log of allLogs) {
      const text = JSON.stringify(log.metadata);
      assert.equal(text.includes("SECRET_DESCRIPTION"), false);
      assert.equal(text.includes("UPDATED_SECRET_DESC"), false);
    }

    // Cross-project GET returns 404
    const crossProjGet = await fetch(`${tasksUrl(orgAId, projectA2Id)}/${task.id}`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(crossProjGet.status, 404);
  });

  it("supports search, filters, deterministic pagination, and cross-project/tenant isolation", async () => {
    const t1Res = await fetch(tasksUrl(orgAId, projectA1Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        title: "Alpha Search Match",
        priority: "URGENT",
        status: "TODO",
        dueDate: "2027-02-01T00:00:00Z",
      }),
    });
    const t2Res = await fetch(tasksUrl(orgAId, projectA1Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({
        title: "Beta Search Match",
        priority: "LOW",
        status: "IN_REVIEW",
        assigneeId: ownerA.id,
        dueDate: "2027-04-01T00:00:00Z",
      }),
    });
    assert.equal(t1Res.status, 201);
    assert.equal(t2Res.status, 201);
    const t1 = ((await t1Res.json()) as { task: { id: string } }).task;
    const t2 = ((await t2Res.json()) as { task: { id: string } }).task;

    // Create task in Project A2 (must not leak into Project A1)
    const a2Res = await fetch(tasksUrl(orgAId, projectA2Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ title: "Project A2 Isolated Task" }),
    });
    assert.equal(a2Res.status, 201);
    const a2Task = ((await a2Res.json()) as { task: { id: string } }).task;

    // Search + filter
    const searchRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}?search=alpha`, {
      headers: authHeader(memberA.accessToken),
    });
    const searchBody = (await searchRes.json()) as { tasks: Array<{ id: string }> };
    assert.equal(searchBody.tasks.length, 1);
    assert.equal(searchBody.tasks[0].id, t1.id);

    // Unassigned filter + due-date range
    const unassignedRes = await fetch(
      `${tasksUrl(orgAId, projectA1Id)}?assigneeId=unassigned&dueAfter=2027-01-01T00:00:00Z&dueBefore=2027-03-01T00:00:00Z`,
      { headers: authHeader(memberA.accessToken) },
    );
    const unassignedBody = (await unassignedRes.json()) as { tasks: Array<{ id: string }> };
    assert.equal(unassignedBody.tasks.length, 1);
    assert.equal(unassignedBody.tasks[0].id, t1.id);

    // Priority + assignee filter
    const filterRes = await fetch(
      `${tasksUrl(orgAId, projectA1Id)}?priority=LOW&assigneeId=${ownerA.id}`,
      { headers: authHeader(memberA.accessToken) },
    );
    const filterBody = (await filterRes.json()) as { tasks: Array<{ id: string }> };
    assert.equal(filterBody.tasks.length, 1);
    assert.equal(filterBody.tasks[0].id, t2.id);

    // Deterministic pagination & no leakage from A2
    const p1Res = await fetch(`${tasksUrl(orgAId, projectA1Id)}?page=1&limit=2`, {
      headers: authHeader(memberA.accessToken),
    });
    const p1Text = await p1Res.text();
    assert.equal(p1Text.includes(a2Task.id), false);
    const p1 = JSON.parse(p1Text) as {
      tasks: Array<{ id: string }>;
      pagination: { total: number; totalPages: number };
    };
    assert.equal(p1.tasks.length, 2);
    assert.equal(p1.pagination.total, 3);
    assert.equal(p1.pagination.totalPages, 2);
  });

  it("enforces archive RBAC, permanent preservation, edit lock, concurrent archive [200, 409], and includeArchived filtering", async () => {
    const createRes = await fetch(tasksUrl(orgAId, projectA1Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ title: "Archive Me", status: "DONE" }),
    });
    assert.equal(createRes.status, 201);
    const { task } = (await createRes.json()) as { task: { id: string; completedAt: string } };

    // MEMBER rejected (403)
    const asMember = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}/archive`, {
      method: "POST",
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(asMember.status, 403);

    // Concurrent archive by OWNER and ADMIN -> strictly [200, 409] and 1 TASK_ARCHIVED log
    const [a1, a2] = await Promise.all([
      fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}/archive`, {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
      }),
      fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}/archive`, {
        method: "POST",
        headers: authHeader(adminA.accessToken),
      }),
    ]);
    assert.deepEqual([a1.status, a2.status].sort((x, y) => x - y), [200, 409]);

    const archiveLogs = await prisma.activityLog.findMany({
      where: { organizationId: orgAId, entityId: task.id, action: "TASK_ARCHIVED" },
      select: { metadata: true },
    });
    assert.equal(archiveLogs.length, 1);

    // Preserved permanently with status & completedAt intact
    const dbTask = await prisma.task.findUnique({
      where: { id: task.id },
      select: { status: true, completedAt: true, archivedAt: true },
    });
    assert.equal(dbTask?.status, "DONE");
    assert.ok(dbTask?.completedAt);
    assert.ok(dbTask?.archivedAt);

    // Read-only GET still works; PATCH & repeat archive return 409
    assert.equal(
      (
        await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
          headers: authHeader(memberA.accessToken),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
          method: "PATCH",
          headers: authHeader(ownerA.accessToken),
          body: JSON.stringify({ title: "Nope" }),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}/archive`, {
          method: "POST",
          headers: authHeader(ownerA.accessToken),
        })
      ).status,
      409,
    );

    // Hidden by default & includeArchived=false; shown with includeArchived=true
    const defText = await (
      await fetch(`${tasksUrl(orgAId, projectA1Id)}?includeArchived=false`, {
        headers: authHeader(memberA.accessToken),
      })
    ).text();
    assert.equal(defText.includes(task.id), false);

    const incText = await (
      await fetch(`${tasksUrl(orgAId, projectA1Id)}?includeArchived=true`, {
        headers: authHeader(memberA.accessToken),
      })
    ).text();
    assert.equal(incText.includes(task.id), true);
  });

  it("coordinates concurrent member removal vs task assignment and preserves unrelated updates when assignee is removed", async () => {
    const createRes = await fetch(tasksUrl(orgAId, projectA1Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ title: "Concurrency Task" }),
    });
    assert.equal(createRes.status, 201);
    const { task } = (await createRes.json()) as { task: { id: string } };

    // Race removing tempMemberA against assigning tempMemberA to task
    const [remRes, assignRes] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/members/${tempMemberRowId}`, {
        method: "DELETE",
        headers: authHeader(ownerA.accessToken),
      }),
      fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
        method: "PATCH",
        headers: authHeader(adminA.accessToken),
        body: JSON.stringify({ assigneeId: tempMemberA.id }),
      }),
    ]);

    assert.equal(remRes.status, 200);
    // Assignment either succeeded BEFORE removal (200) or failed AFTER removal (400)
    assert.ok(assignRes.status === 200 || assignRes.status === 400);

    // Even if assignment won before removal, unrelated updates must still work!
    const unrelatedRes = await fetch(`${tasksUrl(orgAId, projectA1Id)}/${task.id}`, {
      method: "PATCH",
      headers: authHeader(memberA.accessToken),
      body: JSON.stringify({ title: "Concurrency Task Updated" }),
    });
    assert.equal(unrelatedRes.status, 200);

    // Trying to assign the now-removed member to a new task MUST fail with 400
    const newAssignRes = await fetch(tasksUrl(orgAId, projectA1Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ title: "Should fail", assigneeId: tempMemberA.id }),
    });
    assert.equal(newAssignRes.status, 400);
  });

  it("blocks task updates when parent project is archived concurrently", async () => {
    // Use Project A2 so A1 remains usable
    const tRes = await fetch(tasksUrl(orgAId, projectA2Id), {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
      body: JSON.stringify({ title: "Task in A2" }),
    });
    assert.equal(tRes.status, 201);
    const { task } = (await tRes.json()) as { task: { id: string } };

    // Archive Project A2
    const archProj = await fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${projectA2Id}/archive`, {
      method: "POST",
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(archProj.status, 200);

    // Mutating or archiving task under archived Project A2 -> 409
    assert.equal(
      (
        await fetch(`${tasksUrl(orgAId, projectA2Id)}/${task.id}`, {
          method: "PATCH",
          headers: authHeader(ownerA.accessToken),
          body: JSON.stringify({ title: "Blocked" }),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await fetch(`${tasksUrl(orgAId, projectA2Id)}/${task.id}/archive`, {
          method: "POST",
          headers: authHeader(ownerA.accessToken),
        })
      ).status,
      409,
    );
  });
});
