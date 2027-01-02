import type { MemberRole, Prisma, ProjectStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import type {
  CreateCommentInput,
  ListCommentsQuery,
  UpdateCommentInput,
} from "../validators/comment.validators";
import { recordActivityLog } from "./activityLog.service";
import type { RequestMeta } from "./session.service";

/**
 * Explicit public projection for active comments.
 * Author identity is intentionally limited to `id` and `fullName` ONLY
 * (never `email`, `passwordHash`, `tokenHash`, `ipAddress`, or `userAgent`).
 * `deletedAt` is excluded because ordinary read APIs only return active comments.
 */
export const COMMENT_SELECT = {
  id: true,
  organizationId: true,
  taskId: true,
  authorId: true,
  body: true,
  editedAt: true,
  createdAt: true,
  updatedAt: true,
  author: {
    select: {
      id: true,
      fullName: true,
    },
  },
} as const;

interface LockedMemberRow {
  id: string;
  role: MemberRole;
  status: string;
}

interface LockedProjectRow {
  id: string;
  status: ProjectStatus;
  archived_at: Date | null;
}

interface LockedTaskRow {
  id: string;
  archived_at: Date | null;
}

interface LockedCommentRow {
  id: string;
  author_id: string;
  body: string;
  edited_at: Date | null;
  deleted_at: Date | null;
}

/**
 * Global deadlock-free lock order aligned with Stages 5, 9, and 10
 * (documented in `docs/security-notes.md`):
 *   1. organizations        (FOR SHARE)
 *   2. organization_members (FOR SHARE — actor revalidation)
 *   3. projects             (FOR SHARE)
 *   4. tasks                (FOR SHARE — blocks concurrent task archiving)
 *   5. task_comments        (FOR UPDATE — edit and soft-delete only)
 *
 * Note: Inserting into `task_comments` also triggers PostgreSQL FK `FOR KEY SHARE`
 * locks on `organizations`, `(tasks.id, tasks.organization_id)`, and `users(author_id)`,
 * which is compatible with the lock hierarchy above. Global deadlock freedom is not
 * claimed; future user-deactivation endpoints must preserve this ordering.
 */
async function lockOrganizationShare(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM organizations
    WHERE id = ${organizationId}::uuid
      AND is_active = true
      AND deleted_at IS NULL
    FOR SHARE
  `;

  if (rows.length !== 1) {
    throw new HttpError(404, "Organization not found.");
  }
}

async function revalidateActorMember(
  tx: Prisma.TransactionClient,
  organizationId: string,
  actorUserId: string,
): Promise<LockedMemberRow> {
  const rows = await tx.$queryRaw<LockedMemberRow[]>`
    SELECT id, role, status
    FROM organization_members
    WHERE organization_id = ${organizationId}::uuid
      AND user_id = ${actorUserId}::uuid
    FOR SHARE
  `;

  const member = rows[0];
  if (!member) {
    throw new HttpError(404, "Organization not found.");
  }
  if (member.status !== "ACTIVE") {
    throw new HttpError(403, "Organization membership is suspended.");
  }
  return member;
}

async function lockActiveProjectShare(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<LockedProjectRow[]>`
    SELECT id, status, archived_at
    FROM projects
    WHERE id = ${projectId}::uuid
      AND organization_id = ${organizationId}::uuid
    FOR SHARE
  `;

  const project = rows[0];
  if (!project) {
    throw new HttpError(404, "Project not found.");
  }
  if (project.status === "ARCHIVED" || project.archived_at !== null) {
    throw new HttpError(409, "Cannot modify comments under an archived project.");
  }
}

async function lockActiveTaskShare(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  taskId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<LockedTaskRow[]>`
    SELECT id, archived_at
    FROM tasks
    WHERE id = ${taskId}::uuid
      AND project_id = ${projectId}::uuid
      AND organization_id = ${organizationId}::uuid
    FOR SHARE
  `;

  const task = rows[0];
  if (!task) {
    throw new HttpError(404, "Task not found.");
  }
  if (task.archived_at !== null) {
    throw new HttpError(409, "Cannot modify comments under an archived task.");
  }
}

async function lockCommentUpdate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  taskId: string,
  commentId: string,
): Promise<LockedCommentRow> {
  const rows = await tx.$queryRaw<LockedCommentRow[]>`
    SELECT id, author_id, body, edited_at, deleted_at
    FROM task_comments
    WHERE id = ${commentId}::uuid
      AND task_id = ${taskId}::uuid
      AND organization_id = ${organizationId}::uuid
    FOR UPDATE
  `;

  const comment = rows[0];
  if (!comment) {
    throw new HttpError(404, "Comment not found.");
  }
  return comment;
}

async function ensureTaskInHierarchy(
  organizationId: string,
  projectId: string,
  taskId: string,
): Promise<void> {
  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      projectId,
      organizationId,
    },
    select: { id: true },
  });

  if (!task) {
    throw new HttpError(404, "Task not found.");
  }
}

/**
 * Create a plain-text comment on an active task inside an active project.
 * `authorId`, `organizationId`, and `taskId` are derived exclusively from
 * verified route/middleware context. Emits `COMMENT_CREATED` atomically
 * (never logs comment `body`).
 */
export async function createComment(
  organizationId: string,
  projectId: string,
  taskId: string,
  actorUserId: string,
  input: CreateCommentInput,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    await lockOrganizationShare(tx, organizationId);
    await revalidateActorMember(tx, organizationId, actorUserId);
    await lockActiveProjectShare(tx, organizationId, projectId);
    await lockActiveTaskShare(tx, organizationId, projectId, taskId);

    const comment = await tx.taskComment.create({
      data: {
        organizationId,
        taskId,
        authorId: actorUserId,
        body: input.body,
        editedAt: null,
        deletedAt: null,
      },
      select: COMMENT_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "COMMENT_CREATED",
        entityType: "COMMENT",
        entityId: comment.id,
        metadata: {
          projectId,
          taskId,
        },
      },
      meta,
    });

    return comment;
  });
}

/**
 * List active (non-deleted) comments strictly scoped to `(organizationId, projectId, taskId)`.
 * Read-only access remains available under archived projects and tasks.
 * Fixed deterministic conversation ordering: `createdAt ASC, id ASC`.
 */
export async function listTaskComments(
  organizationId: string,
  projectId: string,
  taskId: string,
  query: ListCommentsQuery,
) {
  await ensureTaskInHierarchy(organizationId, projectId, taskId);

  const where: Prisma.TaskCommentWhereInput = {
    organizationId,
    taskId,
    deletedAt: null,
  };

  const skip = (query.page - 1) * query.limit;

  const [comments, total] = await Promise.all([
    prisma.taskComment.findMany({
      where,
      select: COMMENT_SELECT,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip,
      take: query.limit,
    }),
    prisma.taskComment.count({ where }),
  ]);

  return {
    comments,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

/**
 * Retrieve a single active (non-deleted) comment strictly scoped to
 * `(organizationId, projectId, taskId, commentId)`. Returns 404 when missing,
 * deleted, or outside the verified hierarchy.
 */
export async function getTaskCommentById(
  organizationId: string,
  projectId: string,
  taskId: string,
  commentId: string,
) {
  await ensureTaskInHierarchy(organizationId, projectId, taskId);

  const comment = await prisma.taskComment.findFirst({
    where: {
      id: commentId,
      taskId,
      organizationId,
      deletedAt: null,
    },
    select: COMMENT_SELECT,
  });

  if (!comment) {
    throw new HttpError(404, "Comment not found.");
  }

  return comment;
}

/**
 * Edit an existing comment — **original author ONLY** (even OWNER/ADMIN cannot
 * edit another member's comment). Suppresses DB write and audit log on no-op.
 * Emits `COMMENT_UPDATED` atomically without logging comment text.
 */
export async function updateTaskComment(
  organizationId: string,
  projectId: string,
  taskId: string,
  commentId: string,
  actorUserId: string,
  input: UpdateCommentInput,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    await lockOrganizationShare(tx, organizationId);
    await revalidateActorMember(tx, organizationId, actorUserId);
    await lockActiveProjectShare(tx, organizationId, projectId);
    await lockActiveTaskShare(tx, organizationId, projectId, taskId);
    const existing = await lockCommentUpdate(tx, organizationId, taskId, commentId);

    if (existing.author_id.toLowerCase() !== actorUserId.toLowerCase()) {
      throw new HttpError(403, "Only the comment author can edit this comment.");
    }

    if (existing.deleted_at !== null) {
      throw new HttpError(409, "Deleted comments cannot be edited.");
    }

    // No-op suppression: skip write and audit log when normalized body is unchanged
    if (input.body === existing.body) {
      return tx.taskComment.findFirstOrThrow({
        where: { id: existing.id, taskId, organizationId },
        select: COMMENT_SELECT,
      });
    }

    const updated = await tx.taskComment.update({
      where: { id: existing.id },
      data: {
        body: input.body,
        editedAt: new Date(),
      },
      select: COMMENT_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "COMMENT_UPDATED",
        entityType: "COMMENT",
        entityId: updated.id,
        metadata: {
          projectId,
          taskId,
          changedFields: ["body"],
        },
      },
      meta,
    });

    return updated;
  });
}

/**
 * Soft-delete a comment (`deletedAt = now()`, NEVER hard-deletes).
 * - Author may soft-delete their own comment.
 * - Active OWNER and ADMIN may soft-delete another member's comment for moderation.
 * - MEMBER cannot delete another member's comment (403).
 * - Rejects mutations under archived tasks/projects (409), even for moderation.
 * - Rejects repeat deletion with 409 for authorized callers and guarantees exactly
 *   one `COMMENT_DELETED` event under concurrent requests.
 * - Response NEVER echoes the deleted comment `body`.
 */
export async function softDeleteTaskComment(
  organizationId: string,
  projectId: string,
  taskId: string,
  commentId: string,
  actorUserId: string,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    await lockOrganizationShare(tx, organizationId);
    const member = await revalidateActorMember(tx, organizationId, actorUserId);
    await lockActiveProjectShare(tx, organizationId, projectId);
    await lockActiveTaskShare(tx, organizationId, projectId, taskId);
    const existing = await lockCommentUpdate(tx, organizationId, taskId, commentId);

    const isAuthor = existing.author_id.toLowerCase() === actorUserId.toLowerCase();
    const isModerator = member.role === "OWNER" || member.role === "ADMIN";
    if (!isAuthor && !isModerator) {
      throw new HttpError(403, "Insufficient permissions to delete this comment.");
    }

    if (existing.deleted_at !== null) {
      throw new HttpError(409, "Comment is already deleted.");
    }

    const deletedAt = new Date();
    const deleted = await tx.taskComment.update({
      where: { id: existing.id },
      data: { deletedAt },
      select: {
        id: true,
        deletedAt: true,
      },
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "COMMENT_DELETED",
        entityType: "COMMENT",
        entityId: deleted.id,
        metadata: {
          projectId,
          taskId,
          deletedByModeration: !isAuthor,
        },
      },
      meta,
    });

    return {
      commentId: deleted.id,
      deletedAt: deleted.deletedAt,
    };
  });
}
