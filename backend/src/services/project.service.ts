import type { Prisma, ProjectStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import type {
  CreateProjectInput,
  ListProjectsQuery,
  UpdateProjectInput,
} from "../validators/project.validators";
import { recordActivityLog } from "./activityLog.service";
import type { RequestMeta } from "./session.service";

/**
 * Explicit projection exposing minimal creator identity (never `passwordHash`).
 */
export const PROJECT_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  description: true,
  status: true,
  createdById: true,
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
} as const;

interface LockedProjectRow {
  id: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  archived_at: Date | null;
}

/**
 * Atomically create a project scoped to the verified organization and emit
 * a `PROJECT_CREATED` audit log inside the same transaction.
 */
export async function createProject(
  organizationId: string,
  actorUserId: string,
  input: CreateProjectInput,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        organizationId,
        name: input.name,
        description: input.description ?? null,
        status: input.status,
        createdById: actorUserId,
      },
      select: PROJECT_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "PROJECT_CREATED",
        entityType: "PROJECT",
        entityId: project.id,
        metadata: {
          name: project.name,
          status: project.status,
        },
      },
      meta,
    });

    return project;
  });
}

/**
 * List projects strictly scoped to the verified organization with deterministic
 * ordering (`createdAt DESC, id DESC`). Archived projects are excluded by default
 * unless `includeArchived=true` or `status=ARCHIVED` is requested.
 */
export async function listOrganizationProjects(
  organizationId: string,
  query: ListProjectsQuery,
) {
  const where: Prisma.ProjectWhereInput = {
    organizationId,
    ...(query.status
      ? { status: query.status }
      : query.includeArchived
        ? {}
        : { status: { not: "ARCHIVED" }, archivedAt: null }),
  };

  const skip = (query.page - 1) * query.limit;

  const [projects, total] = await Promise.all([
    prisma.project.findMany({
      where,
      select: PROJECT_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: query.limit,
    }),
    prisma.project.count({ where }),
  ]);

  return {
    projects,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

/**
 * Fetch a single project strictly scoped by `(projectId, organizationId)`.
 * Returns 404 for nonexistent or cross-tenant IDs.
 */
export async function getOrganizationProjectById(
  organizationId: string,
  projectId: string,
) {
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      organizationId,
    },
    select: PROJECT_SELECT,
  });

  if (!project) {
    throw new HttpError(404, "Project not found.");
  }

  return project;
}

/**
 * Update a non-archived project inside a row-locked transaction:
 * - Acquires `FOR UPDATE` lock scoped by `(projectId, organizationId)` to serialize
 *   concurrent updates vs. archive operations.
 * - Rejects updates to archived projects with 409.
 * - Suppresses DB update and `PROJECT_UPDATED` log when no fields actually change.
 */
export async function updateOrganizationProject(
  organizationId: string,
  projectId: string,
  actorUserId: string,
  input: UpdateProjectInput,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedProjectRow[]>`
      SELECT id, name, description, status, archived_at
      FROM projects
      WHERE id = ${projectId}::uuid
        AND organization_id = ${organizationId}::uuid
      FOR UPDATE
    `;

    const existing = rows[0];
    if (!existing) {
      throw new HttpError(404, "Project not found.");
    }

    if (existing.status === "ARCHIVED" || existing.archived_at !== null) {
      throw new HttpError(409, "Archived projects cannot be edited.");
    }

    const nextName = input.name ?? existing.name;
    const nextDescription =
      input.description === undefined ? existing.description : input.description;
    const nextStatus = input.status ?? existing.status;

    const changedFields: Array<"name" | "description" | "status"> = [];
    if (nextName !== existing.name) {
      changedFields.push("name");
    }
    if (nextDescription !== existing.description) {
      changedFields.push("description");
    }
    if (nextStatus !== existing.status) {
      changedFields.push("status");
    }

    // No-op suppression: return current project without writing an audit log
    if (changedFields.length === 0) {
      return tx.project.findFirstOrThrow({
        where: { id: existing.id, organizationId },
        select: PROJECT_SELECT,
      });
    }

    const updated = await tx.project.update({
      where: { id: existing.id },
      data: {
        name: nextName,
        description: nextDescription,
        status: nextStatus,
      },
      select: PROJECT_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "PROJECT_UPDATED",
        entityType: "PROJECT",
        entityId: updated.id,
        metadata: {
          changedFields,
          ...(nextName !== existing.name
            ? { previousName: existing.name, newName: updated.name }
            : {}),
          ...(nextStatus !== existing.status
            ? { previousStatus: existing.status, newStatus: updated.status }
            : {}),
        },
      },
      meta,
    });

    return updated;
  });
}

/**
 * Safely archive a project (no hard delete) using an atomic conditional update
 * inside a transaction so concurrent archive calls yield strictly one 200 and
 * one `PROJECT_ARCHIVED` audit log, while losers receive 409.
 */
export async function archiveOrganizationProject(
  organizationId: string,
  projectId: string,
  actorUserId: string,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.project.findFirst({
      where: { id: projectId, organizationId },
      select: { id: true, name: true, status: true, archivedAt: true },
    });

    if (!existing) {
      throw new HttpError(404, "Project not found.");
    }

    if (existing.status === "ARCHIVED" || existing.archivedAt !== null) {
      throw new HttpError(409, "Project is already archived.");
    }

    const now = new Date();
    const claimed = await tx.project.updateMany({
      where: {
        id: existing.id,
        organizationId,
        status: { not: "ARCHIVED" },
        archivedAt: null,
      },
      data: {
        status: "ARCHIVED",
        archivedAt: now,
      },
    });

    if (claimed.count !== 1) {
      throw new HttpError(409, "Project is already archived.");
    }

    const archived = await tx.project.findFirstOrThrow({
      where: { id: existing.id, organizationId },
      select: PROJECT_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId,
      event: {
        action: "PROJECT_ARCHIVED",
        entityType: "PROJECT",
        entityId: archived.id,
        metadata: {
          name: archived.name,
          previousStatus: existing.status,
        },
      },
      meta,
    });

    return archived;
  });
}
