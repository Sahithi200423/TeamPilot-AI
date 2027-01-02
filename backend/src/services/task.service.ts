import type { MemberRole, Prisma, ProjectStatus, TaskPriority, TaskStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import type {
  CreateTaskInput,
  ListTasksQuery,
  UpdateTaskInput,
} from "../validators/task.validators";
import { recordActivityLog } from "./activityLog.service";
import type { RequestMeta } from "./session.service";

/**
 * Explicit projection exposing minimal creator/assignee identity
 * (never `passwordHash`, `tokenHash`, `ipAddress`, or `userAgent`).
 */
export const TASK_SELECT = {
  id: true,
  organizationId: true,
  projectId: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  assigneeId: true,
  createdById: true,
  dueDate: true,
  position: true,
  completedAt: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: {
    select: {
      id: true,
      fullName: true,
      email: true,
    },
  },
  assignee: {
    select: {
      id: true,
      fullName: true,
      email: true,
    },
  },
} as const;

interface LockedProjectRow {
  id: string;
  status: ProjectStatus;
  archived_at: Date | null;
}

interface LockedTaskRow {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  assignee_id: string | null;
  due_date: Date | null;
  position: number;
  completed_at: Date | null;
  archived_at: Date | null;
}

interface LockedMemberRow {
  id: string;
  role: MemberRole;
  status: string;
}

interface LockedUserRow {
  id: string;
  is_active: boolean;
}

/**
 * Global deadlock-free lock order matching Stage 5 (organization.service.ts)
 * and Stage 9 (project.service.ts):
 *   1. organizations (FOR SHARE)
 *   2. projects      (FOR SHARE)
 *   3. tasks         (FOR UPDATE — on task update/archive only)
 *   4. users         (FOR SHARE — when assigning/reassigning)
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
  allowedRoles: MemberRole[],
): Promise<void> {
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
  if (!allowedRoles.includes(member.role)) {
    throw new HttpError(403, "Insufficient organization permissions.");
  }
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
    throw new HttpError(409, "Cannot modify tasks under an archived project.");
  }
}

async function lockTaskUpdate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  taskId: string,
): Promise<LockedTaskRow> {
  const rows = await tx.$queryRaw<LockedTaskRow[]>`
    SELECT id, title, description, status, priority, assignee_id, due_date, position, completed_at, archived_at
    FROM tasks
    WHERE id = ${taskId}::uuid
      AND project_id = ${projectId}::uuid
      AND organization_id = ${organizationId}::uuid
    FOR UPDATE
  `;

  const task = rows[0];
  if (!task) {
    throw new HttpError(404, "Task not found.");
  }

  return task;
}

async function validateActiveAssignee(
  tx: Prisma.TransactionClient,
  organizationId: string,
  assigneeId: string,
): Promise<void> {
  // Verify user exists and is active (FOR SHARE blocks concurrent deactivation)
  const userRows = await tx.$queryRaw<LockedUserRow[]>`
    SELECT id, is_active
    FROM users
    WHERE id = ${assigneeId}::uuid
    FOR SHARE
  `;

  if (!userRows[0] || !userRows[0].is_active) {
    throw new HttpError(400, "Assignee must be an active member of this organization.");
  }

  // Parent org row is already locked FOR SHARE, blocking concurrent member removal/suspension
  const memberRows = await tx.$queryRaw<LockedMemberRow[]>`
    SELECT id, role, status
    FROM organization_members
    WHERE organization_id = ${organizationId}::uuid
      AND user_id = ${assigneeId}::uuid
    FOR SHARE
  `;

  if (!memberRows[0] || memberRows[0].status !== "ACTIVE") {
    throw new HttpError(400, "Assignee must be an active member of this organization.");
  }
}

async function ensureProjectInOrganization(
  organizationId: string,
  projectId: string,
): Promise<void> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, organizationId },
    select: { id: true },
  });

  if (!project) {
    throw new HttpError(404, "Project not found.");
  }
}

function datesEqual(a: Date | null, b: Date | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.getTime() === b.getTime();
}

/**
 * Create a task inside an active project belonging to the verified organization.
 * Records `TASK_CREATED` (including initial `assigneeId`) atomically inside the
 * same transaction — no duplicate `TASK_ASSIGNED` event is emitted on creation.
 */
export async function createTask(
  organizationId: string,
  projectId: string,
  actorUserId: string,
  input: CreateTaskInput,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    await lockOrganizationShare(tx, organizationId);
    await revalidateActorMember(tx, organizationId, actorUserId, [
      "OWNER",
      "ADMIN",
      "MEMBER",
    ]);
    await lockActiveProjectShare(tx, organizationId, projectId);

    const assigneeId = input.assigneeId ? input.assigneeId.toLowerCase() : null;
    if (assigneeId !== null) {
      await validateActiveAssignee(tx, organizationId, assigneeId);
    }

    const now = new Date();
    const completedAt = input.status === "DONE" ? now : null;

    const task = await tx.task.create({
      data: {
        organizationId,
        projectId,
        title: input.title,
        description: input.description ?? null,
        status: input.status,
        priority: input.priority,
        assigneeId,
        createdById: actorUserId,
        dueDate: input.dueDate ?? null,
        position: input.position,
        completedAt,
      },
      select: TASK_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "TASK_CREATED",
        entityType: "TASK",
        entityId: task.id,
        metadata: {
          projectId,
          title: task.title,
          status: task.status,
          priority: task.priority,
          assigneeId: task.assigneeId,
          dueDate: task.dueDate ? task.dueDate.toISOString() : null,
        },
      },
      meta,
    });

    return task;
  });
}

/**
 * List tasks strictly scoped to `(organizationId, projectId)` with bounded pagination,
 * filters, title search, archive filter (excluded by default), and deterministic
 * ordering with `id DESC` tie-breaker.
 */
export async function listProjectTasks(
  organizationId: string,
  projectId: string,
  query: ListTasksQuery,
) {
  await ensureProjectInOrganization(organizationId, projectId);

  const dueDateFilter: Prisma.DateTimeNullableFilter = {};
  if (query.dueAfter) dueDateFilter.gte = query.dueAfter;
  if (query.dueBefore) dueDateFilter.lte = query.dueBefore;

  const where: Prisma.TaskWhereInput = {
    organizationId,
    projectId,
    ...(query.includeArchived ? {} : { archivedAt: null }),
    ...(query.status ? { status: query.status } : {}),
    ...(query.priority ? { priority: query.priority } : {}),
    ...(query.assigneeId
      ? { assigneeId: query.assigneeId === "unassigned" ? null : query.assigneeId }
      : {}),
    ...(query.dueAfter || query.dueBefore ? { dueDate: dueDateFilter } : {}),
    ...(query.search
      ? {
          title: {
            contains: query.search,
            mode: "insensitive",
          },
        }
      : {}),
  };

  const skip = (query.page - 1) * query.limit;

  const [tasks, total] = await Promise.all([
    prisma.task.findMany({
      where,
      select: TASK_SELECT,
      orderBy: [{ [query.sortBy]: query.sortOrder }, { id: "desc" }],
      skip,
      take: query.limit,
    }),
    prisma.task.count({ where }),
  ]);

  return {
    tasks,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

/**
 * Retrieve a single task strictly scoped by `(organizationId, projectId, taskId)`.
 * Read-only access to archived tasks is allowed (consistent with Stage 9 projects).
 */
export async function getProjectTaskById(
  organizationId: string,
  projectId: string,
  taskId: string,
) {
  await ensureProjectInOrganization(organizationId, projectId);

  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      projectId,
      organizationId,
    },
    select: TASK_SELECT,
  });

  if (!task) {
    throw new HttpError(404, "Task not found.");
  }

  return task;
}

/**
 * Update a non-archived task under a non-archived project inside a locked transaction.
 * - Revalidates actor's active membership & role inside the transaction.
 * - Blocks archived tasks or tasks under archived projects with 409.
 * - Validates newly assigned/reassigned users are active org members + active users.
 * - Preserves historical assignees when unchanged or omitted.
 * - Manages `completedAt` on entering/exiting `DONE` and preserves it otherwise.
 * - Emits granular audit logs (`TASK_UPDATED`, `TASK_STATUS_CHANGED`,
 *   `TASK_ASSIGNED`, `TASK_UNASSIGNED`) only for actual changes (0 logs on no-op).
 */
export async function updateProjectTask(
  organizationId: string,
  projectId: string,
  taskId: string,
  actorUserId: string,
  input: UpdateTaskInput,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    await lockOrganizationShare(tx, organizationId);
    await revalidateActorMember(tx, organizationId, actorUserId, [
      "OWNER",
      "ADMIN",
      "MEMBER",
    ]);
    await lockActiveProjectShare(tx, organizationId, projectId);
    const existing = await lockTaskUpdate(tx, organizationId, projectId, taskId);

    if (existing.archived_at !== null) {
      throw new HttpError(409, "Archived tasks cannot be edited.");
    }

    const nextTitle = input.title ?? existing.title;
    const nextDescription =
      input.description === undefined ? existing.description : input.description;
    const nextStatus = input.status ?? existing.status;
    const nextPriority = input.priority ?? existing.priority;
    const existingAssigneeId = existing.assignee_id
      ? existing.assignee_id.toLowerCase()
      : null;
    const nextAssigneeId =
      input.assigneeId === undefined
        ? existingAssigneeId
        : input.assigneeId === null
          ? null
          : input.assigneeId.toLowerCase();
    const nextDueDate =
      input.dueDate === undefined ? existing.due_date : input.dueDate;
    const nextPosition = input.position ?? existing.position;

    const assigneeChanged = nextAssigneeId !== existingAssigneeId;
    if (assigneeChanged && nextAssigneeId !== null) {
      await validateActiveAssignee(tx, organizationId, nextAssigneeId);
    }

    const statusChanged = nextStatus !== existing.status;
    const now = new Date();
    let nextCompletedAt = existing.completed_at;
    if (statusChanged) {
      if (nextStatus === "DONE") {
        nextCompletedAt = now;
      } else if (existing.status === "DONE") {
        nextCompletedAt = null;
      }
    }

    const generalChangedFields: Array<
      "title" | "description" | "priority" | "dueDate" | "position"
    > = [];
    if (nextTitle !== existing.title) generalChangedFields.push("title");
    if (nextDescription !== existing.description) generalChangedFields.push("description");
    if (nextPriority !== existing.priority) generalChangedFields.push("priority");
    if (!datesEqual(nextDueDate, existing.due_date)) generalChangedFields.push("dueDate");
    if (nextPosition !== existing.position) generalChangedFields.push("position");

    // No-op suppression: return current task without updating or emitting logs
    if (generalChangedFields.length === 0 && !statusChanged && !assigneeChanged) {
      return tx.task.findFirstOrThrow({
        where: { id: existing.id, projectId, organizationId },
        select: TASK_SELECT,
      });
    }

    const updated = await tx.task.update({
      where: { id: existing.id },
      data: {
        title: nextTitle,
        description: nextDescription,
        status: nextStatus,
        priority: nextPriority,
        assigneeId: nextAssigneeId,
        dueDate: nextDueDate,
        position: nextPosition,
        completedAt: nextCompletedAt,
      },
      select: TASK_SELECT,
    });

    if (generalChangedFields.length > 0) {
      await recordActivityLog(tx, {
        organizationId,
        actorId: actorUserId,
        event: {
          action: "TASK_UPDATED",
          entityType: "TASK",
          entityId: updated.id,
          metadata: {
            projectId,
            changedFields: generalChangedFields,
            ...(nextTitle !== existing.title
              ? { previousTitle: existing.title, newTitle: updated.title }
              : {}),
            ...(nextPriority !== existing.priority
              ? { previousPriority: existing.priority, newPriority: updated.priority }
              : {}),
            ...(!datesEqual(nextDueDate, existing.due_date)
              ? {
                  previousDueDate: existing.due_date ? existing.due_date.toISOString() : null,
                  newDueDate: updated.dueDate ? updated.dueDate.toISOString() : null,
                }
              : {}),
            ...(nextPosition !== existing.position
              ? { previousPosition: existing.position, newPosition: updated.position }
              : {}),
          },
        },
        meta,
      });
    }

    if (statusChanged) {
      await recordActivityLog(tx, {
        organizationId,
        actorId: actorUserId,
        event: {
          action: "TASK_STATUS_CHANGED",
          entityType: "TASK",
          entityId: updated.id,
          metadata: {
            projectId,
            previousStatus: existing.status,
            newStatus: updated.status,
            completedAt: updated.completedAt ? updated.completedAt.toISOString() : null,
          },
        },
        meta,
      });
    }

    if (assigneeChanged) {
      if (nextAssigneeId !== null) {
        await recordActivityLog(tx, {
          organizationId,
          actorId: actorUserId,
          event: {
            action: "TASK_ASSIGNED",
            entityType: "TASK",
            entityId: updated.id,
            metadata: {
              projectId,
              previousAssigneeId: existingAssigneeId,
              newAssigneeId: nextAssigneeId,
            },
          },
          meta,
        });
      } else if (existingAssigneeId !== null) {
        await recordActivityLog(tx, {
          organizationId,
          actorId: actorUserId,
          event: {
            action: "TASK_UNASSIGNED",
            entityType: "TASK",
            entityId: updated.id,
            metadata: {
              projectId,
              previousAssigneeId: existingAssigneeId,
            },
          },
          meta,
        });
      }
    }

    return updated;
  });
}

/**
 * Safely archive a task (no hard delete) — OWNER and ADMIN only.
 * Locks `organizations (SHARE)` -> `projects (SHARE)` -> `tasks (UPDATE)` so:
 * - Concurrent archive calls yield strictly one 200 and one 409 with one log.
 * - `metadata.previousStatus` is always read from the locked row (zero stale race).
 * - Preserves `status`, `completedAt`, comments, and history.
 */
export async function archiveProjectTask(
  organizationId: string,
  projectId: string,
  taskId: string,
  actorUserId: string,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    await lockOrganizationShare(tx, organizationId);
    await revalidateActorMember(tx, organizationId, actorUserId, ["OWNER", "ADMIN"]);
    await lockActiveProjectShare(tx, organizationId, projectId);
    const existing = await lockTaskUpdate(tx, organizationId, projectId, taskId);

    if (existing.archived_at !== null) {
      throw new HttpError(409, "Task is already archived.");
    }

    const archived = await tx.task.update({
      where: { id: existing.id },
      data: { archivedAt: new Date() },
      select: TASK_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "TASK_ARCHIVED",
        entityType: "TASK",
        entityId: archived.id,
        metadata: {
          projectId,
          title: archived.title,
          previousStatus: existing.status,
        },
      },
      meta,
    });

    return archived;
  });
}
