import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app";
import { prisma } from "../src/config/prisma";
import { createRefreshSession } from "../src/services/session.service";
import { signAccessToken } from "../src/utils/jwt";
import { hashPassword } from "../src/utils/password";
import { assertIsolatedTestDatabase, closeTestResources } from "./helpers/testDbGuard";

interface TestUser {
  id: string;
  email: string;
  fullName: string;
  accessToken: string;
}

describe("Stage 12 dashboard & analytics read-only APIs", () => {
  let server: Server | undefined;
  let baseUrl: string;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const suffix = crypto.randomBytes(5).toString("hex");

  const authHeader = (token: string) => ({
    Authorization: `Bearer ${token}`,
  });

  let ownerA: TestUser;
  let adminA: TestUser;
  let memberA: TestUser;
  let idleMemberA: TestUser;
  let suspendedA: TestUser;
  let inactiveUserA: TestUser;
  let removedMemberA: TestUser;
  let ownerEmpty: TestUser;
  let ownerB: TestUser;

  let orgAId: string;
  let orgEmptyId: string;
  let orgBId: string;

  let projPlanningId: string;
  let projActiveId: string;
  let projOnHoldId: string;
  let projCompletedId: string;
  let projArchivedId: string;

  const dashUrl = (orgId: string, path: string) =>
    `${baseUrl}/api/orgs/${orgId}/dashboard/${path}`;

  async function makeUser(label: string, isActive = true): Promise<TestUser> {
    const email = `s12.${label.toLowerCase()}.${suffix}@example.com`;
    const fullName = `Stage12 ${label}`;
    const passwordHash = await hashPassword("Valid!Stage12Password");
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName, isActive },
      select: { id: true, email: true, fullName: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage12-test-suite",
    });
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      accessToken: session.accessToken,
    };
  }

  before(async () => {
    await assertIsolatedTestDatabase(prisma);

    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    ownerA = await makeUser("ownerA");
    adminA = await makeUser("adminA");
    memberA = await makeUser("memberA");
    idleMemberA = await makeUser("idleMemberA");
    suspendedA = await makeUser("suspendedA");
    inactiveUserA = await makeUser("inactiveUserA", false);
    removedMemberA = await makeUser("removedMemberA");
    ownerEmpty = await makeUser("ownerEmpty");
    ownerB = await makeUser("ownerB");

    const [orgA, orgEmpty, orgB] = await Promise.all([
      prisma.organization.create({
        data: { name: `Stage12 Org A ${suffix}`, slug: `s12-a-${suffix}` },
        select: { id: true },
      }),
      prisma.organization.create({
        data: { name: `Stage12 Empty ${suffix}`, slug: `s12-e-${suffix}` },
        select: { id: true },
      }),
      prisma.organization.create({
        data: { name: `Stage12 Org B ${suffix}`, slug: `s12-b-${suffix}` },
        select: { id: true },
      }),
    ]);
    orgAId = orgA.id;
    orgEmptyId = orgEmpty.id;
    orgBId = orgB.id;
    createdOrgIds.push(orgAId, orgEmptyId, orgBId);

    // Org A has 4 active usable members (ownerA, adminA, memberA, idleMemberA),
    // 1 suspended member, 1 deactivated user with ACTIVE membership row,
    // and removedMemberA is NOT in organization_members (simulates removal).
    await prisma.organizationMember.createMany({
      data: [
        { organizationId: orgAId, userId: ownerA.id, role: "OWNER", status: "ACTIVE" },
        { organizationId: orgAId, userId: adminA.id, role: "ADMIN", status: "ACTIVE" },
        { organizationId: orgAId, userId: memberA.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgAId, userId: idleMemberA.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgAId, userId: suspendedA.id, role: "MEMBER", status: "SUSPENDED" },
        { organizationId: orgAId, userId: inactiveUserA.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgEmptyId, userId: ownerEmpty.id, role: "OWNER", status: "ACTIVE" },
        { organizationId: orgBId, userId: ownerB.id, role: "OWNER", status: "ACTIVE" },
      ],
    });

    const [pPlan, pAct, pHold, pComp, pArch, pB] = await Promise.all([
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: "Alpha Planning",
          status: "PLANNING",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: "Beta Active",
          status: "ACTIVE",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: "Gamma Hold",
          status: "ON_HOLD",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: "Delta Completed",
          status: "COMPLETED",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: "Epsilon Archived",
          status: "ARCHIVED",
          archivedAt: new Date(),
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgBId,
          name: "Org B Secret Project",
          status: "ACTIVE",
          createdById: ownerB.id,
        },
        select: { id: true },
      }),
    ]);

    projPlanningId = pPlan.id;
    projActiveId = pAct.id;
    projOnHoldId = pHold.id;
    projCompletedId = pComp.id;
    projArchivedId = pArch.id;

    const pastDue = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const futureDue = new Date(Date.now() + 72 * 60 * 60 * 1000);

    // Org A eligible tasks = 9 total:
    //  - projPlanning: 0 tasks (zero-task project!)
    //  - projActive: 7 eligible tasks + 1 archived task (excluded)
    //  - projOnHold: 1 eligible task
    //  - projCompleted: 1 eligible task
    //  - projArchived: 1 task (excluded because parent project is archived!)
    //
    // Breakdown of the 9 eligible tasks:
    //  Status:   TODO=3, IN_PROGRESS=2, IN_REVIEW=1, DONE=3 (completionRate = 3/9*100 = 33.33)
    //  Priority: LOW=2, MEDIUM=3, HIGH=2, URGENT=2
    //  Overdue:  3 (t1 TODO pastDue, t2 IN_PROGRESS pastDue, t4 IN_REVIEW pastDue)
    //            (t3 DONE pastDue is NOT overdue; futureDue & null are NOT overdue)
    //  Assignees:
    //    active: ownerA=2 (1 unfinished overdue, 1 done), adminA=1 (unfinished overdue),
    //            memberA=2 (1 unfinished, 1 done), idleMemberA=0
    //    unassigned: 1 (t6)
    //    inactiveAssigned: 3 (t7 suspendedA, t8 inactiveUserA, t9 removedMemberA)
    await prisma.task.createMany({
      data: [
        // 1: TODO, URGENT, pastDue (OVERDUE), ownerA
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T1 overdue todo",
          status: "TODO",
          priority: "URGENT",
          assigneeId: ownerA.id,
          createdById: ownerA.id,
          dueDate: pastDue,
        },
        // 2: IN_PROGRESS, HIGH, pastDue (OVERDUE), adminA
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T2 overdue in progress",
          status: "IN_PROGRESS",
          priority: "HIGH",
          assigneeId: adminA.id,
          createdById: ownerA.id,
          dueDate: pastDue,
        },
        // 3: DONE, MEDIUM, pastDue (NOT overdue), ownerA
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T3 done past due",
          status: "DONE",
          priority: "MEDIUM",
          assigneeId: ownerA.id,
          createdById: ownerA.id,
          dueDate: pastDue,
          completedAt: new Date(),
        },
        // 4: IN_REVIEW, HIGH, pastDue (OVERDUE), memberA
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T4 overdue review",
          status: "IN_REVIEW",
          priority: "HIGH",
          assigneeId: memberA.id,
          createdById: ownerA.id,
          dueDate: pastDue,
        },
        // 5: DONE, LOW, futureDue (NOT overdue), memberA
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T5 done future",
          status: "DONE",
          priority: "LOW",
          assigneeId: memberA.id,
          createdById: ownerA.id,
          dueDate: futureDue,
          completedAt: new Date(),
        },
        // 6: TODO, MEDIUM, null dueDate (NOT overdue), UNASSIGNED
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T6 unassigned",
          status: "TODO",
          priority: "MEDIUM",
          assigneeId: null,
          createdById: ownerA.id,
          dueDate: null,
        },
        // 7: TODO, LOW, futureDue, suspendedA (INACTIVE ASSIGNED)
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T7 suspended assignee",
          status: "TODO",
          priority: "LOW",
          assigneeId: suspendedA.id,
          createdById: ownerA.id,
          dueDate: futureDue,
        },
        // 8: IN_PROGRESS, MEDIUM, null dueDate, inactiveUserA (INACTIVE ASSIGNED)
        {
          organizationId: orgAId,
          projectId: projOnHoldId,
          title: "T8 deactivated user assignee",
          status: "IN_PROGRESS",
          priority: "MEDIUM",
          assigneeId: inactiveUserA.id,
          createdById: ownerA.id,
          dueDate: null,
        },
        // 9: DONE, URGENT, null dueDate, removedMemberA (INACTIVE ASSIGNED)
        {
          organizationId: orgAId,
          projectId: projCompletedId,
          title: "T9 removed member assignee",
          status: "DONE",
          priority: "URGENT",
          assigneeId: removedMemberA.id,
          createdById: ownerA.id,
          dueDate: null,
          completedAt: new Date(),
        },
        // EXCLUDED: archived task under active project
        {
          organizationId: orgAId,
          projectId: projActiveId,
          title: "T_EXCLUDED archived task",
          status: "TODO",
          priority: "URGENT",
          assigneeId: null,
          createdById: ownerA.id,
          dueDate: pastDue,
          archivedAt: new Date(),
        },
        // EXCLUDED: task under archived project
        {
          organizationId: orgAId,
          projectId: projArchivedId,
          title: "T_EXCLUDED under archived project",
          status: "TODO",
          priority: "URGENT",
          assigneeId: ownerA.id,
          createdById: ownerA.id,
          dueDate: pastDue,
        },
        // EXCLUDED: cross-tenant task in Org B
        {
          organizationId: orgBId,
          projectId: pB.id,
          title: "Org B Secret Task",
          status: "TODO",
          priority: "URGENT",
          assigneeId: ownerB.id,
          createdById: ownerB.id,
          dueDate: pastDue,
        },
      ],
    });
  });

  after(async () => {
    try {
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
      await closeTestResources(prisma, server);
    }
  });

  it("computes accurate overview metrics, handles empty org, excludes archived & cross-tenant data, and leaks zero PII", async () => {
    const res = await fetch(dashUrl(orgAId, "overview"), {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(res.status, 200);
    const raw = await res.text();
    assert.equal(raw.includes("passwordHash"), false);
    assert.equal(raw.includes("@example.com"), false);
    assert.equal(raw.includes("removedMemberA"), false);
    assert.equal(raw.includes("suspendedA"), false);

    const body = JSON.parse(raw) as {
      status: string;
      calculatedAt: string;
      overview: {
        projects: { total: number; byStatus: Record<string, number> };
        tasks: {
          total: number;
          byStatus: Record<string, number>;
          byPriority: Record<string, number>;
          overdue: number;
          unassigned: number;
          inactiveAssigned: number;
          completionRate: number;
        };
        team: {
          activeMembers: number;
          suspendedMembers: number;
          activeByRole: Record<string, number>;
        };
      };
    };

    assert.equal(body.status, "ok");
    assert.ok(Date.parse(body.calculatedAt) > 0);
    assert.deepEqual(body.overview.projects, {
      total: 4,
      byStatus: { PLANNING: 1, ACTIVE: 1, ON_HOLD: 1, COMPLETED: 1 },
    });
    assert.deepEqual(body.overview.tasks, {
      total: 9,
      byStatus: { TODO: 3, IN_PROGRESS: 2, IN_REVIEW: 1, DONE: 3 },
      byPriority: { LOW: 2, MEDIUM: 3, HIGH: 2, URGENT: 2 },
      overdue: 3,
      unassigned: 1,
      inactiveAssigned: 3,
      completionRate: 33.33,
    });
    assert.deepEqual(body.overview.team, {
      activeMembers: 4,
      suspendedMembers: 1,
      activeByRole: { OWNER: 1, ADMIN: 1, MEMBER: 2 },
    });

    // Empty org returns zeros cleanly (zero division safe!)
    const emptyRes = await fetch(dashUrl(orgEmptyId, "overview"), {
      headers: authHeader(ownerEmpty.accessToken),
    });
    assert.equal(emptyRes.status, 200);
    const emptyBody = (await emptyRes.json()) as typeof body;
    assert.equal(emptyBody.overview.projects.total, 0);
    assert.equal(emptyBody.overview.tasks.total, 0);
    assert.equal(emptyBody.overview.tasks.completionRate, 0);
    assert.equal(emptyBody.overview.tasks.overdue, 0);
    assert.equal(emptyBody.overview.tasks.unassigned, 0);
    assert.equal(emptyBody.overview.tasks.inactiveAssigned, 0);
  });

  it("returns paginated, filtered, sorted project analytics including zero-task projects and excluding archived", async () => {
    const res = await fetch(`${dashUrl(orgAId, "projects")}?sortBy=name&sortOrder=asc&limit=2&page=1`, {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      status: string;
      projects: Array<{
        projectId: string;
        name: string;
        status: string;
        totalTasks: number;
        todoCount: number;
        inProgressCount: number;
        inReviewCount: number;
        doneCount: number;
        overdueCount: number;
        completionRate: number;
      }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };

    assert.equal(body.status, "ok");
    assert.deepEqual(body.pagination, { page: 1, limit: 2, total: 4, totalPages: 2 });
    assert.equal(body.projects.length, 2);

    // Alpha Planning (0 tasks, completionRate 0)
    assert.equal(body.projects[0].projectId, projPlanningId);
    assert.equal(body.projects[0].totalTasks, 0);
    assert.equal(body.projects[0].completionRate, 0);
    assert.equal(body.projects[0].overdueCount, 0);

    // Beta Active (7 eligible tasks, 2 done => 28.57%, 3 overdue)
    assert.equal(body.projects[1].projectId, projActiveId);
    assert.equal(body.projects[1].totalTasks, 7);
    assert.equal(body.projects[1].todoCount, 3);
    assert.equal(body.projects[1].inProgressCount, 1);
    assert.equal(body.projects[1].inReviewCount, 1);
    assert.equal(body.projects[1].doneCount, 2);
    assert.equal(body.projects[1].overdueCount, 3);
    assert.equal(body.projects[1].completionRate, 28.57);

    // Page 2 has Gamma Hold & Delta Completed (no archived project!)
    const page2 = (await (
      await fetch(`${dashUrl(orgAId, "projects")}?sortBy=name&sortOrder=asc&limit=2&page=2`, {
        headers: authHeader(memberA.accessToken),
      })
    ).json()) as typeof body;
    assert.equal(page2.projects.length, 2);
    assert.equal(page2.projects.some((p) => p.projectId === projArchivedId), false);
    assert.deepEqual(
      page2.projects.map((p) => p.projectId),
      [projCompletedId, projOnHoldId],
    );

    // Status filter
    const filtered = (await (
      await fetch(`${dashUrl(orgAId, "projects")}?status=COMPLETED`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).json()) as typeof body;
    assert.equal(filtered.pagination.total, 1);
    assert.equal(filtered.projects[0].projectId, projCompletedId);
    assert.equal(filtered.projects[0].completionRate, 100);
  });

  it("enforces workload RBAC, separates unassigned/inactive counts, hides emails/former members, and matches overview totals", async () => {
    // MEMBER rejected (403)
    const memberRes = await fetch(dashUrl(orgAId, "workload"), {
      headers: authHeader(memberA.accessToken),
    });
    assert.equal(memberRes.status, 403);

    // ADMIN and OWNER allowed (200)
    const adminRes = await fetch(dashUrl(orgAId, "workload"), {
      headers: authHeader(adminA.accessToken),
    });
    assert.equal(adminRes.status, 200);

    const ownerRes = await fetch(`${dashUrl(orgAId, "workload")}?sortBy=assignedTasks&sortOrder=desc`, {
      headers: authHeader(ownerA.accessToken),
    });
    assert.equal(ownerRes.status, 200);
    const raw = await ownerRes.text();
    assert.equal(raw.includes("@example.com"), false, "Emails must not be exposed");
    assert.equal(raw.includes("passwordHash"), false);
    assert.equal(raw.includes(removedMemberA.id), false, "Removed member must not appear");
    assert.equal(raw.includes(suspendedA.id), false, "Suspended member must not appear");
    assert.equal(raw.includes(inactiveUserA.id), false, "Deactivated user must not appear");
    assert.equal(raw.includes(ownerB.id), false, "Cross-tenant member must not appear");

    const body = JSON.parse(raw) as {
      status: string;
      summary: { unassignedTasks: number; inactiveAssignedTasks: number };
      members: Array<{
        userId: string;
        fullName: string;
        role: string;
        assignedTasks: number;
        unfinishedTasks: number;
        completedTasks: number;
        overdueTasks: number;
      }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };

    assert.equal(body.status, "ok");
    assert.deepEqual(body.summary, { unassignedTasks: 1, inactiveAssignedTasks: 3 });
    assert.equal(body.pagination.total, 4);

    const byId = new Map(body.members.map((m) => [m.userId, m]));
    assert.deepEqual(byId.get(ownerA.id), {
      userId: ownerA.id,
      fullName: ownerA.fullName,
      role: "OWNER",
      assignedTasks: 2,
      unfinishedTasks: 1,
      completedTasks: 1,
      overdueTasks: 1,
    });
    assert.deepEqual(byId.get(adminA.id), {
      userId: adminA.id,
      fullName: adminA.fullName,
      role: "ADMIN",
      assignedTasks: 1,
      unfinishedTasks: 1,
      completedTasks: 0,
      overdueTasks: 1,
    });
    assert.deepEqual(byId.get(memberA.id), {
      userId: memberA.id,
      fullName: memberA.fullName,
      role: "MEMBER",
      assignedTasks: 2,
      unfinishedTasks: 1,
      completedTasks: 1,
      overdueTasks: 1,
    });
    // Zero-workload active member IS included
    assert.deepEqual(byId.get(idleMemberA.id), {
      userId: idleMemberA.id,
      fullName: idleMemberA.fullName,
      role: "MEMBER",
      assignedTasks: 0,
      unfinishedTasks: 0,
      completedTasks: 0,
      overdueTasks: 0,
    });

    // Cross-endpoint consistency: activeAssigned + unassigned + inactiveAssigned === overview.tasks.total
    const activeAssignedSum = body.members.reduce((sum, m) => sum + m.assignedTasks, 0);
    assert.equal(
      activeAssignedSum + body.summary.unassignedTasks + body.summary.inactiveAssignedTasks,
      9,
    );
  });

  it("enforces auth, RBAC, tenant isolation, strict Zod validation, and produces zero mutations or audit logs", async () => {
    const [logsBefore, tasksBefore, projectsBefore] = await Promise.all([
      prisma.activityLog.count({ where: { organizationId: orgAId } }),
      prisma.task.count({ where: { organizationId: orgAId } }),
      prisma.project.count({ where: { organizationId: orgAId } }),
    ]);

    const expiredJwt = signAccessToken(ownerA.id, crypto.randomUUID(), -10);
    for (const path of ["overview", "projects", "workload"]) {
      // Unauth / invalid JWT / expired JWT -> 401
      assert.equal((await fetch(dashUrl(orgAId, path))).status, 401);
      assert.equal(
        (await fetch(dashUrl(orgAId, path), { headers: { Authorization: "Bearer bad" } })).status,
        401,
      );
      assert.equal(
        (await fetch(dashUrl(orgAId, path), { headers: { Authorization: `Bearer ${expiredJwt}` } }))
          .status,
        401,
      );
      // Non-member -> 404
      assert.equal(
        (await fetch(dashUrl(orgAId, path), { headers: authHeader(ownerB.accessToken) })).status,
        404,
      );
      // Suspended -> 403
      assert.equal(
        (await fetch(dashUrl(orgAId, path), { headers: authHeader(suspendedA.accessToken) }))
          .status,
        403,
      );
      // Malformed orgId UUID -> 400
      assert.equal(
        (await fetch(dashUrl("not-a-uuid", path), { headers: authHeader(ownerA.accessToken) }))
          .status,
        400,
      );
    }

    // Invalid query params -> 400
    for (const badUrl of [
      `${dashUrl(orgAId, "projects")}?status=ARCHIVED`,
      `${dashUrl(orgAId, "projects")}?sortBy=invalidField`,
      `${dashUrl(orgAId, "projects")}?page=0`,
      `${dashUrl(orgAId, "projects")}?page=1001`,
      `${dashUrl(orgAId, "projects")}?limit=101`,
      `${dashUrl(orgAId, "projects")}?organizationId=${orgBId}`,
      `${dashUrl(orgAId, "workload")}?sortBy=email`,
      `${dashUrl(orgAId, "workload")}?limit=0`,
      `${dashUrl(orgAId, "workload")}?unknown=1`,
    ]) {
      assert.equal(
        (await fetch(badUrl, { headers: authHeader(ownerA.accessToken) })).status,
        400,
        `Expected 400 for ${badUrl}`,
      );
    }

    // Verify read-only: zero mutations and zero activity logs emitted
    const [logsAfter, tasksAfter, projectsAfter] = await Promise.all([
      prisma.activityLog.count({ where: { organizationId: orgAId } }),
      prisma.task.count({ where: { organizationId: orgAId } }),
      prisma.project.count({ where: { organizationId: orgAId } }),
    ]);
    assert.equal(logsAfter, logsBefore);
    assert.equal(tasksAfter, tasksBefore);
    assert.equal(projectsAfter, projectsBefore);
  });
});
