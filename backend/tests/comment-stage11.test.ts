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

describe("Stage 11 task comments CRUD, RBAC, tenant isolation, concurrency & audit logs", () => {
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
  let memberA1: TestUser;
  let memberA2: TestUser;
  let suspendedA: TestUser;
  let tempSuspendMemberA: TestUser;
  let tempDemoteAdminA: TestUser;
  let ownerB: TestUser;

  let orgAId: string;
  let orgBId: string;
  let projectA1Id: string;
  let projectA2Id: string;
  let projectAArchivedId: string;
  let projectARaceArchiveId: string;
  let projectBId: string;

  let taskA1Id: string;
  let taskA2Id: string;
  let taskAArchivedId: string;
  let taskARaceArchiveId: string;
  let taskAProjectRaceId: string;
  let taskBId: string;

  let commentBId: string;
  let commentA2Id: string;

  let tempSuspendMemberRowId: string;
  let tempDemoteAdminRowId: string;

  const commentsUrl = (orgId: string, projectId: string, taskId: string) =>
    `${baseUrl}/api/orgs/${orgId}/projects/${projectId}/tasks/${taskId}/comments`;

  async function makeUser(label: string): Promise<TestUser> {
    const email = `s11.${label.toLowerCase()}.${suffix}@example.com`;
    const fullName = `Stage11 ${label}`;
    const passwordHash = await hashPassword("Valid!Stage11Password");
    const user = await prisma.user.create({
      data: { email, passwordHash, fullName },
      select: { id: true, email: true, fullName: true },
    });
    createdUserIds.push(user.id);
    const session = await createRefreshSession(user.id, {
      ipAddress: "127.0.0.1",
      userAgent: "stage11-test-suite",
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
    memberA1 = await makeUser("memberA1");
    memberA2 = await makeUser("memberA2");
    suspendedA = await makeUser("suspendedA");
    tempSuspendMemberA = await makeUser("tempSuspendMemberA");
    tempDemoteAdminA = await makeUser("tempDemoteAdminA");
    ownerB = await makeUser("ownerB");

    const [orgA, orgB] = await Promise.all([
      prisma.organization.create({
        data: { name: `Stage11 Org A ${suffix}`, slug: `s11-a-${suffix}` },
        select: { id: true },
      }),
      prisma.organization.create({
        data: { name: `Stage11 Org B ${suffix}`, slug: `s11-b-${suffix}` },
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
        { organizationId: orgAId, userId: memberA1.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgAId, userId: memberA2.id, role: "MEMBER", status: "ACTIVE" },
        { organizationId: orgAId, userId: suspendedA.id, role: "MEMBER", status: "SUSPENDED" },
        { organizationId: orgBId, userId: ownerB.id, role: "OWNER", status: "ACTIVE" },
      ],
    });

    const [suspRow, demoteRow] = await Promise.all([
      prisma.organizationMember.create({
        data: {
          organizationId: orgAId,
          userId: tempSuspendMemberA.id,
          role: "MEMBER",
          status: "ACTIVE",
        },
        select: { id: true },
      }),
      prisma.organizationMember.create({
        data: {
          organizationId: orgAId,
          userId: tempDemoteAdminA.id,
          role: "ADMIN",
          status: "ACTIVE",
        },
        select: { id: true },
      }),
    ]);
    tempSuspendMemberRowId = suspRow.id;
    tempDemoteAdminRowId = demoteRow.id;

    const [pA1, pA2, pAArch, pARace, pB] = await Promise.all([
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
          name: `Project A Archived ${suffix}`,
          status: "ARCHIVED",
          archivedAt: new Date(),
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.project.create({
        data: {
          organizationId: orgAId,
          name: `Project A Race ${suffix}`,
          status: "ACTIVE",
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
    projectARaceArchiveId = pARace.id;
    projectBId = pB.id;

    const [tA1, tA2, tAArch, tARace, tAProjRace, tB] = await Promise.all([
      prisma.task.create({
        data: {
          organizationId: orgAId,
          projectId: projectA1Id,
          title: "Task A1 Active",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.task.create({
        data: {
          organizationId: orgAId,
          projectId: projectA2Id,
          title: "Task A2 Other Project",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.task.create({
        data: {
          organizationId: orgAId,
          projectId: projectA1Id,
          title: "Task A Archived",
          archivedAt: new Date(),
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.task.create({
        data: {
          organizationId: orgAId,
          projectId: projectA1Id,
          title: "Task A Archive Race",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.task.create({
        data: {
          organizationId: orgAId,
          projectId: projectARaceArchiveId,
          title: "Task Under Project Race",
          createdById: ownerA.id,
        },
        select: { id: true },
      }),
      prisma.task.create({
        data: {
          organizationId: orgBId,
          projectId: projectBId,
          title: "Task B Private",
          createdById: ownerB.id,
        },
        select: { id: true },
      }),
    ]);
    taskA1Id = tA1.id;
    taskA2Id = tA2.id;
    taskAArchivedId = tAArch.id;
    taskARaceArchiveId = tARace.id;
    taskAProjectRaceId = tAProjRace.id;
    taskBId = tB.id;

    const [cB, cA2] = await Promise.all([
      prisma.taskComment.create({
        data: {
          organizationId: orgBId,
          taskId: taskBId,
          authorId: ownerB.id,
          body: "Org B Secret Comment",
        },
        select: { id: true },
      }),
      prisma.taskComment.create({
        data: {
          organizationId: orgAId,
          taskId: taskA2Id,
          authorId: ownerA.id,
          body: "Task A2 Isolated Comment",
        },
        select: { id: true },
      }),
    ]);
    commentBId = cB.id;
    commentA2Id = cA2.id;
  });

  after(async () => {
    try {
      // FK-safe exact-ID cleanup scoped strictly to test fixtures created above
      if (createdOrgIds.length > 0) {
        await prisma.activityLog.deleteMany({
          where: { organizationId: { in: createdOrgIds } },
        });
        await prisma.taskComment.deleteMany({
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

  it("supports create, minimal author projection, list pagination/sorting, detail, edit, no-op suppression, and audit privacy", async () => {
    const secretBody = "CONFIDENTIAL_COMMENT_BODY_DO_NOT_LOG";
    const createRes = await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
      method: "POST",
      headers: authHeader(memberA1.accessToken),
      body: JSON.stringify({ body: `  ${secretBody}  ` }),
    });
    assert.equal(createRes.status, 201);
    const rawCreate = await createRes.text();
    assert.equal(rawCreate.includes("passwordHash"), false);
    assert.equal(rawCreate.includes("ipAddress"), false);
    assert.equal(rawCreate.includes("userAgent"), false);
    assert.equal(rawCreate.includes(memberA1.email), false, "Author email must not be exposed");
    assert.equal(rawCreate.includes("deletedAt"), false, "Active comment must omit deletedAt");

    const { comment } = JSON.parse(rawCreate) as {
      comment: {
        id: string;
        body: string;
        authorId: string;
        editedAt: string | null;
        createdAt: string;
        author: { id: string; fullName: string };
      };
    };
    assert.equal(comment.body, secretBody);
    assert.equal(comment.authorId, memberA1.id);
    assert.equal(comment.editedAt, null);
    assert.deepEqual(comment.author, { id: memberA1.id, fullName: memberA1.fullName });

    // Detail retrieval
    const getRes = await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${comment.id}`, {
      headers: authHeader(memberA2.accessToken),
    });
    assert.equal(getRes.status, 200);

    // No-op edit (whitespace variance only) -> 0 writes, editedAt stays null, 0 new logs
    const noopRes = await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${comment.id}`, {
      method: "PATCH",
      headers: authHeader(memberA1.accessToken),
      body: JSON.stringify({ body: `   ${secretBody}\n` }),
    });
    assert.equal(noopRes.status, 200);
    const noopBody = (await noopRes.json()) as { comment: { editedAt: string | null } };
    assert.equal(noopBody.comment.editedAt, null);
    assert.equal(
      await prisma.activityLog.count({
        where: { organizationId: orgAId, entityId: comment.id },
      }),
      1,
    );

    // Real edit -> sets editedAt, preserves createdAt & authorId, writes COMMENT_UPDATED without body
    const updatedText = "UPDATED_SECRET_COMMENT_TEXT";
    const editRes = await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${comment.id}`, {
      method: "PATCH",
      headers: authHeader(memberA1.accessToken),
      body: JSON.stringify({ body: updatedText }),
    });
    assert.equal(editRes.status, 200);
    const editBody = (await editRes.json()) as {
      comment: {
        body: string;
        authorId: string;
        createdAt: string;
        editedAt: string | null;
      };
    };
    assert.equal(editBody.comment.body, updatedText);
    assert.equal(editBody.comment.authorId, memberA1.id);
    assert.equal(editBody.comment.createdAt, comment.createdAt);
    assert.ok(editBody.comment.editedAt !== null);

    // Check audit logs never contain comment body text
    const logs = await prisma.activityLog.findMany({
      where: { organizationId: orgAId, entityId: comment.id },
      orderBy: { createdAt: "asc" },
      select: { action: true, entityType: true, metadata: true },
    });
    assert.deepEqual(
      logs.map((l) => [l.action, l.entityType]),
      [
        ["COMMENT_CREATED", "COMMENT"],
        ["COMMENT_UPDATED", "COMMENT"],
      ],
    );
    for (const log of logs) {
      const json = JSON.stringify(log.metadata);
      assert.equal(json.includes("CONFIDENTIAL_COMMENT"), false);
      assert.equal(json.includes("UPDATED_SECRET_COMMENT"), false);
    }

    // Add second comment to test deterministic createdAt ASC, id ASC pagination
    const c2Res = await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
      method: "POST",
      headers: authHeader(memberA2.accessToken),
      body: JSON.stringify({ body: "Second comment — नमस्ते 世界 🚀" }),
    });
    assert.equal(c2Res.status, 201);
    const { comment: c2 } = (await c2Res.json()) as { comment: { id: string; body: string } };
    assert.equal(c2.body, "Second comment — नमस्ते 世界 🚀");

    const page1 = (await (
      await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}?page=1&limit=1`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).json()) as {
      comments: Array<{ id: string }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };
    assert.equal(page1.comments.length, 1);
    assert.equal(page1.comments[0].id, comment.id);
    assert.equal(page1.pagination.total, 2);
    assert.equal(page1.pagination.totalPages, 2);

    const page2 = (await (
      await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}?page=2&limit=1`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).json()) as { comments: Array<{ id: string }> };
    assert.equal(page2.comments.length, 1);
    assert.equal(page2.comments[0].id, c2.id);
  });

  it("enforces authentication, JWT validity, RBAC authorship/moderation, and soft-delete lifecycle", async () => {
    // Unauthenticated, malformed JWT, expired JWT -> 401
    assert.equal((await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id))).status, 401);
    assert.equal(
      (
        await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
          headers: { Authorization: "Bearer bad-jwt" },
        })
      ).status,
      401,
    );
    const expiredJwt = signAccessToken(ownerA.id, crypto.randomUUID(), -10);
    assert.equal(
      (
        await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
          headers: { Authorization: `Bearer ${expiredJwt}` },
        })
      ).status,
      401,
    );

    // Non-member -> 404; suspended -> 403
    assert.equal(
      (
        await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
          headers: authHeader(ownerB.accessToken),
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
          headers: authHeader(suspendedA.accessToken),
        })
      ).status,
      403,
    );

    // Create 3 comments by memberA1 for own-delete, OWNER moderation, ADMIN moderation
    const makeMemberComment = async (text: string) => {
      const r = await fetch(commentsUrl(orgAId, projectA1Id, taskA1Id), {
        method: "POST",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify({ body: text }),
      });
      assert.equal(r.status, 201);
      return ((await r.json()) as { comment: { id: string } }).comment.id;
    };
    const ownDelId = await makeMemberComment("Author self delete");
    const ownerModId = await makeMemberComment("Owner moderation delete");
    const adminModId = await makeMemberComment("Admin moderation delete");

    // Another MEMBER cannot edit or delete memberA1's comment -> 403
    assert.equal(
      (
        await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
          method: "PATCH",
          headers: authHeader(memberA2.accessToken),
          body: JSON.stringify({ body: "Should fail" }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
          method: "DELETE",
          headers: authHeader(memberA2.accessToken),
        })
      ).status,
      403,
    );

    // OWNER and ADMIN CANNOT edit another author's comment -> 403
    for (const actor of [ownerA, adminA]) {
      const res = await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
        method: "PATCH",
        headers: authHeader(actor.accessToken),
        body: JSON.stringify({ body: "No editing others" }),
      });
      assert.equal(res.status, 403);
    }

    // Author soft-deletes own comment -> 200 without returning body; DB row preserved
    const selfDelRes = await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
      method: "DELETE",
      headers: authHeader(memberA1.accessToken),
    });
    assert.equal(selfDelRes.status, 200);
    const selfDelText = await selfDelRes.text();
    assert.equal(selfDelText.includes("Author self delete"), false);
    assert.equal(selfDelText.includes('"body"'), false);

    const dbDeleted = await prisma.taskComment.findUniqueOrThrow({
      where: { id: ownDelId },
      select: { body: true, deletedAt: true },
    });
    assert.equal(dbDeleted.body, "Author self delete");
    assert.ok(dbDeleted.deletedAt !== null);

    // Hidden from list and detail (404); repeat delete & edit return 409; no duplicate logs
    assert.equal(
      (
        await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
          headers: authHeader(ownerA.accessToken),
        })
      ).status,
      404,
    );
    const listAfterDel = await (
      await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}?limit=100`, {
        headers: authHeader(ownerA.accessToken),
      })
    ).text();
    assert.equal(listAfterDel.includes(ownDelId), false);
    assert.equal(
      (
        await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
          method: "PATCH",
          headers: authHeader(memberA1.accessToken),
          body: JSON.stringify({ body: "Edit after delete" }),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${ownDelId}`, {
          method: "DELETE",
          headers: authHeader(memberA1.accessToken),
        })
      ).status,
      409,
    );
    assert.equal(
      await prisma.activityLog.count({
        where: { organizationId: orgAId, entityId: ownDelId, action: "COMMENT_DELETED" },
      }),
      1,
    );

    // OWNER & ADMIN moderation deletion -> deletedByModeration: true
    for (const [actor, cId] of [
      [ownerA, ownerModId],
      [adminA, adminModId],
    ] as const) {
      const modRes = await fetch(`${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${cId}`, {
        method: "DELETE",
        headers: authHeader(actor.accessToken),
      });
      assert.equal(modRes.status, 200);
      const delLog = await prisma.activityLog.findFirstOrThrow({
        where: { organizationId: orgAId, entityId: cId, action: "COMMENT_DELETED" },
        select: { metadata: true },
      });
      assert.deepEqual(delLog.metadata, {
        projectId: projectA1Id,
        taskId: taskA1Id,
        deletedByModeration: true,
      });
    }
  });

  it("enforces strict cross-tenant, cross-project, cross-task isolation and archived parent rules", async () => {
    // Cross-org / cross-project / cross-task read, create, edit, delete -> 404
    const badUrls = [
      commentsUrl(orgAId, projectBId, taskBId),
      commentsUrl(orgAId, projectA1Id, taskBId),
      commentsUrl(orgAId, projectA1Id, taskA2Id),
      commentsUrl(orgBId, projectBId, taskBId),
    ];
    for (const url of badUrls) {
      assert.equal((await fetch(url, { headers: authHeader(ownerA.accessToken) })).status, 404);
      assert.equal(
        (
          await fetch(url, {
            method: "POST",
            headers: authHeader(ownerA.accessToken),
            body: JSON.stringify({ body: "Cross scope fail" }),
          })
        ).status,
        404,
      );
    }

    const badItemUrls = [
      `${commentsUrl(orgAId, projectBId, taskBId)}/${commentBId}`,
      `${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${commentBId}`,
      `${commentsUrl(orgAId, projectA1Id, taskA1Id)}/${commentA2Id}`,
    ];
    for (const itemUrl of badItemUrls) {
      assert.equal((await fetch(itemUrl, { headers: authHeader(ownerA.accessToken) })).status, 404);
      assert.equal(
        (
          await fetch(itemUrl, {
            method: "PATCH",
            headers: authHeader(ownerA.accessToken),
            body: JSON.stringify({ body: "Tamper" }),
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await fetch(itemUrl, {
            method: "DELETE",
            headers: authHeader(ownerA.accessToken),
          })
        ).status,
        404,
      );
    }

    // Verify Org B & A2 comments untouched
    const [dbB, dbA2] = await Promise.all([
      prisma.taskComment.findUniqueOrThrow({ where: { id: commentBId }, select: { body: true, deletedAt: true } }),
      prisma.taskComment.findUniqueOrThrow({ where: { id: commentA2Id }, select: { body: true, deletedAt: true } }),
    ]);
    assert.equal(dbB.body, "Org B Secret Comment");
    assert.equal(dbB.deletedAt, null);
    assert.equal(dbA2.body, "Task A2 Isolated Comment");
    assert.equal(dbA2.deletedAt, null);

    // Seed historical comment under archived task & archived project
    const tUnderArchivedProj = await prisma.task.create({
      data: {
        organizationId: orgAId,
        projectId: projectAArchivedId,
        title: "Task Under Archived Project",
        createdById: ownerA.id,
      },
      select: { id: true },
    });
    const [histTaskComment, histProjComment] = await Promise.all([
      prisma.taskComment.create({
        data: {
          organizationId: orgAId,
          taskId: taskAArchivedId,
          authorId: ownerA.id,
          body: "Historical comment on archived task",
        },
        select: { id: true },
      }),
      prisma.taskComment.create({
        data: {
          organizationId: orgAId,
          taskId: tUnderArchivedProj.id,
          authorId: ownerA.id,
          body: "Historical comment on archived project",
        },
        select: { id: true },
      }),
    ]);

    // Read-only GET allowed (200); POST / PATCH / DELETE (even by OWNER) blocked (409)
    for (const [pId, tId, cId] of [
      [projectA1Id, taskAArchivedId, histTaskComment.id],
      [projectAArchivedId, tUnderArchivedProj.id, histProjComment.id],
    ]) {
      const base = commentsUrl(orgAId, pId, tId);
      assert.equal((await fetch(base, { headers: authHeader(memberA1.accessToken) })).status, 200);
      assert.equal(
        (await fetch(`${base}/${cId}`, { headers: authHeader(memberA1.accessToken) })).status,
        200,
      );
      assert.equal(
        (
          await fetch(base, {
            method: "POST",
            headers: authHeader(ownerA.accessToken),
            body: JSON.stringify({ body: "Blocked" }),
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await fetch(`${base}/${cId}`, {
            method: "PATCH",
            headers: authHeader(ownerA.accessToken),
            body: JSON.stringify({ body: "Blocked edit" }),
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await fetch(`${base}/${cId}`, {
            method: "DELETE",
            headers: authHeader(ownerA.accessToken),
          })
        ).status,
        409,
      );
    }
  });

  it("validates comment body strictly including length, NUL, surrogates, UUIDs, pagination, and protected fields", async () => {
    const base = commentsUrl(orgAId, projectA1Id, taskA1Id);

    // Invalid payloads -> 400
    for (const payload of [
      {},
      { body: "" },
      { body: "   \n\t  " },
      { body: "A".repeat(5001) },
      { body: "hello\u0000world" },
      { body: "bad\uD800surrogate" },
      { body: 12345 },
      { body: "valid", organizationId: orgBId },
      { body: "valid", taskId: taskBId },
      { body: "valid", authorId: ownerB.id },
      { body: "valid", deletedAt: new Date().toISOString() },
      { body: "valid", extraField: true },
    ]) {
      const res = await fetch(base, {
        method: "POST",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400, `Expected 400 for payload: ${JSON.stringify(payload).slice(0, 80)}`);
    }

    // Valid 5000-character body -> 201
    const maxRes = await fetch(base, {
      method: "POST",
      headers: authHeader(memberA1.accessToken),
      body: JSON.stringify({ body: "X".repeat(5000) }),
    });
    assert.equal(maxRes.status, 201);

    // Malformed UUID params & invalid pagination -> 400
    assert.equal(
      (
        await fetch(commentsUrl(orgAId, "bad-uuid", taskA1Id), {
          headers: authHeader(memberA1.accessToken),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(commentsUrl(orgAId, projectA1Id, "bad-uuid"), {
          headers: authHeader(memberA1.accessToken),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${base}/bad-uuid`, {
          headers: authHeader(memberA1.accessToken),
        })
      ).status,
      400,
    );
    assert.equal(
      (await fetch(`${base}?page=0`, { headers: authHeader(memberA1.accessToken) })).status,
      400,
    );
    assert.equal(
      (await fetch(`${base}?page=1001`, { headers: authHeader(memberA1.accessToken) })).status,
      400,
    );
    assert.equal(
      (await fetch(`${base}?limit=101`, { headers: authHeader(memberA1.accessToken) })).status,
      400,
    );
  });

  it("handles concurrent deletes, edit-vs-delete, concurrent edits, archive races, suspension, demotion, and audit rollback", async () => {
    const base = commentsUrl(orgAId, projectA1Id, taskA1Id);

    const createOne = async (actor: TestUser, body: string, targetBase = base) => {
      const r = await fetch(targetBase, {
        method: "POST",
        headers: authHeader(actor.accessToken),
        body: JSON.stringify({ body }),
      });
      assert.equal(r.status, 201);
      return ((await r.json()) as { comment: { id: string } }).comment.id;
    };

    // 1. Concurrent duplicate deletion -> strictly [200, 409] and 1 COMMENT_DELETED log
    const dupDelId = await createOne(memberA1, "Duplicate delete target");
    const [d1, d2] = await Promise.all([
      fetch(`${base}/${dupDelId}`, { method: "DELETE", headers: authHeader(ownerA.accessToken) }),
      fetch(`${base}/${dupDelId}`, { method: "DELETE", headers: authHeader(adminA.accessToken) }),
    ]);
    assert.deepEqual([d1.status, d2.status].sort((a, b) => a - b), [200, 409]);
    assert.equal(
      await prisma.activityLog.count({
        where: { organizationId: orgAId, entityId: dupDelId, action: "COMMENT_DELETED" },
      }),
      1,
    );

    // 2. Concurrent edit vs soft-delete -> DB state & audit logs match winning order
    const evdId = await createOne(memberA1, "Edit vs delete initial");
    const [evdPatch, evdDel] = await Promise.all([
      fetch(`${base}/${evdId}`, {
        method: "PATCH",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify({ body: "Edit vs delete updated" }),
      }),
      fetch(`${base}/${evdId}`, {
        method: "DELETE",
        headers: authHeader(adminA.accessToken),
      }),
    ]);
    assert.equal(evdDel.status, 200);
    assert.ok(evdPatch.status === 200 || evdPatch.status === 409);
    const [evdDb, evdUpdateLogs] = await Promise.all([
      prisma.taskComment.findUniqueOrThrow({
        where: { id: evdId },
        select: { body: true, deletedAt: true },
      }),
      prisma.activityLog.count({
        where: { organizationId: orgAId, entityId: evdId, action: "COMMENT_UPDATED" },
      }),
    ]);
    assert.ok(evdDb.deletedAt !== null);
    if (evdPatch.status === 200) {
      assert.equal(evdDb.body, "Edit vs delete updated");
      assert.equal(evdUpdateLogs, 1);
    } else {
      assert.equal(evdDb.body, "Edit vs delete initial");
      assert.equal(evdUpdateLogs, 0);
    }

    // 3. Concurrent edits on same comment -> both succeed, 2 COMMENT_UPDATED logs, editedAt set
    const ccEditId = await createOne(memberA1, "Concurrent edit start");
    const [e1, e2] = await Promise.all([
      fetch(`${base}/${ccEditId}`, {
        method: "PATCH",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify({ body: "Concurrent edit A" }),
      }),
      fetch(`${base}/${ccEditId}`, {
        method: "PATCH",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify({ body: "Concurrent edit B" }),
      }),
    ]);
    assert.equal(e1.status, 200);
    assert.equal(e2.status, 200);
    const ccEditDb = await prisma.taskComment.findUniqueOrThrow({
      where: { id: ccEditId },
      select: { body: true, editedAt: true },
    });
    assert.ok(ccEditDb.body === "Concurrent edit A" || ccEditDb.body === "Concurrent edit B");
    assert.ok(ccEditDb.editedAt !== null);
    assert.equal(
      await prisma.activityLog.count({
        where: { organizationId: orgAId, entityId: ccEditId, action: "COMMENT_UPDATED" },
      }),
      2,
    );

    // 4. Concurrent task archive vs comment creation
    const [tArch, cRace] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${projectA1Id}/tasks/${taskARaceArchiveId}/archive`, {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
      }),
      fetch(commentsUrl(orgAId, projectA1Id, taskARaceArchiveId), {
        method: "POST",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify({ body: "Task archive race comment" }),
      }),
    ]);
    assert.equal(tArch.status, 200);
    assert.ok(cRace.status === 201 || cRace.status === 409);
    const taskRaceCount = await prisma.taskComment.count({
      where: { organizationId: orgAId, taskId: taskARaceArchiveId },
    });
    assert.equal(taskRaceCount, cRace.status === 201 ? 1 : 0);

    // 5. Concurrent project archive vs comment mutation
    const projRaceBase = commentsUrl(orgAId, projectARaceArchiveId, taskAProjectRaceId);
    const projRaceCommentId = await createOne(memberA1, "Project race initial", projRaceBase);
    const [pArch, pPatch] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/projects/${projectARaceArchiveId}/archive`, {
        method: "POST",
        headers: authHeader(ownerA.accessToken),
      }),
      fetch(`${projRaceBase}/${projRaceCommentId}`, {
        method: "PATCH",
        headers: authHeader(memberA1.accessToken),
        body: JSON.stringify({ body: "Project race updated" }),
      }),
    ]);
    assert.equal(pArch.status, 200);
    assert.ok(pPatch.status === 200 || pPatch.status === 409);
    const pRaceDb = await prisma.taskComment.findUniqueOrThrow({
      where: { id: projRaceCommentId },
      select: { body: true },
    });
    assert.equal(
      pRaceDb.body,
      pPatch.status === 200 ? "Project race updated" : "Project race initial",
    );

    // 6. Concurrent membership suspension vs comment edit
    const suspCommentId = await createOne(tempSuspendMemberA, "Suspend race initial");
    const [suspRes, suspEdit] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/members/${tempSuspendMemberRowId}/status`, {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ status: "SUSPENDED" }),
      }),
      fetch(`${base}/${suspCommentId}`, {
        method: "PATCH",
        headers: authHeader(tempSuspendMemberA.accessToken),
        body: JSON.stringify({ body: "Suspend race mutated" }),
      }),
    ]);
    assert.equal(suspRes.status, 200);
    assert.ok(suspEdit.status === 200 || suspEdit.status === 403);
    const suspDb = await prisma.taskComment.findUniqueOrThrow({
      where: { id: suspCommentId },
      select: { body: true },
    });
    assert.equal(
      suspDb.body,
      suspEdit.status === 200 ? "Suspend race mutated" : "Suspend race initial",
    );

    // 7. Concurrent role demotion (ADMIN -> MEMBER) vs moderation deletion
    const demoteCommentId = await createOne(memberA1, "Demotion moderation target");
    const [demoteRes, modDelRes] = await Promise.all([
      fetch(`${baseUrl}/api/orgs/${orgAId}/members/${tempDemoteAdminRowId}/role`, {
        method: "PATCH",
        headers: authHeader(ownerA.accessToken),
        body: JSON.stringify({ role: "MEMBER" }),
      }),
      fetch(`${base}/${demoteCommentId}`, {
        method: "DELETE",
        headers: authHeader(tempDemoteAdminA.accessToken),
      }),
    ]);
    assert.equal(demoteRes.status, 200);
    assert.ok(modDelRes.status === 200 || modDelRes.status === 403);
    const demoteDelLogs = await prisma.activityLog.count({
      where: { organizationId: orgAId, entityId: demoteCommentId, action: "COMMENT_DELETED" },
    });
    assert.equal(demoteDelLogs, modDelRes.status === 200 ? 1 : 0);

    // 8. Activity log failure rolls back create, edit, and delete atomically
    const rbCommentId = await createOne(memberA1, "Rollback baseline body");
    const origTx = prisma.$transaction.bind(prisma);
    const mutablePrisma = prisma as unknown as { $transaction: typeof prisma.$transaction };
    try {
      mutablePrisma.$transaction = (async (fn: unknown, options?: unknown) => {
        if (typeof fn !== "function") {
          return origTx(fn as never, options as never);
        }
        return origTx(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === "activityLog") {
                return new Proxy(target.activityLog, {
                  get(logTarget, logProp, logReceiver) {
                    if (logProp === "create") {
                      return async () => {
                        throw new Error("Simulated comment audit failure");
                      };
                    }
                    return Reflect.get(logTarget, logProp, logReceiver);
                  },
                });
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return (fn as (client: typeof tx) => Promise<unknown>)(proxiedTx);
        }, options as never);
      }) as typeof prisma.$transaction;

      assert.equal(
        (
          await fetch(base, {
            method: "POST",
            headers: authHeader(memberA1.accessToken),
            body: JSON.stringify({ body: "Rollback create body" }),
          })
        ).status,
        500,
      );
      assert.equal(
        (
          await fetch(`${base}/${rbCommentId}`, {
            method: "PATCH",
            headers: authHeader(memberA1.accessToken),
            body: JSON.stringify({ body: "Rollback edit body" }),
          })
        ).status,
        500,
      );
      assert.equal(
        (
          await fetch(`${base}/${rbCommentId}`, {
            method: "DELETE",
            headers: authHeader(memberA1.accessToken),
          })
        ).status,
        500,
      );
    } finally {
      mutablePrisma.$transaction = origTx;
    }

    assert.equal(
      await prisma.taskComment.count({
        where: { organizationId: orgAId, body: "Rollback create body" },
      }),
      0,
    );
    const rbDb = await prisma.taskComment.findUniqueOrThrow({
      where: { id: rbCommentId },
      select: { body: true, editedAt: true, deletedAt: true },
    });
    assert.equal(rbDb.body, "Rollback baseline body");
    assert.equal(rbDb.editedAt, null);
    assert.equal(rbDb.deletedAt, null);
  });
});
