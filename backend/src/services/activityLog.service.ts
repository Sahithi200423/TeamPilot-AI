import {
  Prisma,
  type ActivityEntityType,
  type ActorType,
  type MemberRole,
  type MemberStatus,
  type ProjectStatus,
} from "@prisma/client";
import { prisma } from "../config/prisma";
import type { ListActivityLogsQuery } from "../validators/activityLog.validators";
import type { RequestMeta } from "./session.service";

const MAX_METADATA_BYTES = 4096;

const SENSITIVE_KEY_TOKENS = [
  "password",
  "passwordhash",
  "currentpassword",
  "token",
  "tokenhash",
  "invitetoken",
  "refreshtoken",
  "accesstoken",
  "secret",
  "authorization",
  "cookie",
  "apikey",
] as const;

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE_KEY_TOKENS.some((token) => normalized.includes(token));
}

/**
 * Defense-in-depth recursive safeguard that strips sensitive keys and bounds
 * serialized metadata size. Primary protection is always the explicit per-event
 * allowlist builder below.
 */
export function sanitizeActivityMetadata(
  input: Record<string, unknown>,
  depth = 0,
): Prisma.InputJsonObject {
  if (depth > 4) {
    return {};
  }

  const sanitized: Record<string, Prisma.InputJsonValue | null> = {};

  for (const [key, value] of Object.entries(input)) {
    if (isSensitiveKey(key) || value === undefined) {
      continue;
    }

    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      sanitized[key] = value;
    } else if (value instanceof Date) {
      sanitized[key] = value.toISOString();
    } else if (Array.isArray(value)) {
      sanitized[key] = value
        .slice(0, 20)
        .map((item) => {
          if (
            item === null ||
            typeof item === "string" ||
            typeof item === "number" ||
            typeof item === "boolean"
          ) {
            return item;
          }
          if (item instanceof Date) {
            return item.toISOString();
          }
          if (typeof item === "object") {
            return sanitizeActivityMetadata(item as Record<string, unknown>, depth + 1);
          }
          return null;
        });
    } else if (typeof value === "object") {
      sanitized[key] = sanitizeActivityMetadata(value as Record<string, unknown>, depth + 1);
    }
  }

  if (depth === 0) {
    const serialized = JSON.stringify(sanitized);
    if (Buffer.byteLength(serialized, "utf8") > MAX_METADATA_BYTES) {
      return { truncated: true };
    }
  }

  return sanitized as Prisma.InputJsonObject;
}

/**
 * Explicit discriminated union defining exact allowlisted metadata fields
 * permitted for every Stage 8 audit event.
 */
export type ActivityEventPayload =
  | {
      action: "ORGANIZATION_CREATED";
      entityType: "ORGANIZATION";
      entityId: string;
      metadata: { name: string; slug: string };
    }
  | {
      action: "ORGANIZATION_UPDATED";
      entityType: "ORGANIZATION";
      entityId: string;
      metadata: { previousName: string; newName: string };
    }
  | {
      action: "OWNERSHIP_TRANSFERRED";
      entityType: "ORGANIZATION";
      entityId: string;
      metadata: {
        previousOwnerMemberId: string;
        previousOwnerUserId: string;
        previousOwnerNewRole: MemberRole;
        newOwnerMemberId: string;
        newOwnerUserId: string;
        newOwnerPreviousRole: MemberRole;
      };
    }
  | {
      action: "MEMBER_ROLE_UPDATED";
      entityType: "MEMBER";
      entityId: string;
      metadata: { targetUserId: string; previousRole: MemberRole; newRole: MemberRole };
    }
  | {
      action: "MEMBER_STATUS_UPDATED";
      entityType: "MEMBER";
      entityId: string;
      metadata: {
        targetUserId: string;
        previousStatus: MemberStatus;
        newStatus: MemberStatus;
      };
    }
  | {
      action: "MEMBER_REMOVED";
      entityType: "MEMBER";
      entityId: string;
      metadata: {
        targetUserId: string;
        removedRole: MemberRole;
        removedStatus: MemberStatus;
      };
    }
  | {
      action: "INVITATION_CREATED";
      entityType: "INVITATION";
      entityId: string;
      metadata: { email: string; role: MemberRole; expiresAt: string };
    }
  | {
      action: "INVITATION_REVOKED";
      entityType: "INVITATION";
      entityId: string;
      metadata: { email: string; role: MemberRole };
    }
  | {
      action: "INVITATION_ACCEPTED";
      entityType: "INVITATION";
      entityId: string;
      metadata: { email: string; role: MemberRole; membershipId: string };
    }
  | {
      action: "PROJECT_CREATED";
      entityType: "PROJECT";
      entityId: string;
      metadata: { name: string; status: ProjectStatus };
    }
  | {
      action: "PROJECT_UPDATED";
      entityType: "PROJECT";
      entityId: string;
      metadata: {
        changedFields: Array<"name" | "description" | "status">;
        previousName?: string;
        newName?: string;
        previousStatus?: ProjectStatus;
        newStatus?: ProjectStatus;
      };
    }
  | {
      action: "PROJECT_ARCHIVED";
      entityType: "PROJECT";
      entityId: string;
      metadata: { name: string; previousStatus: ProjectStatus };
    };

/**
 * Primary defense: copies ONLY explicitly allowlisted fields for each event.
 * Any unexpected extra properties passed at runtime are dropped before sanitization.
 */
export function buildAllowlistedMetadata(
  event: ActivityEventPayload,
): Prisma.InputJsonObject {
  let allowlisted: Record<string, unknown>;

  switch (event.action) {
    case "ORGANIZATION_CREATED":
      allowlisted = {
        name: event.metadata.name,
        slug: event.metadata.slug,
      };
      break;
    case "ORGANIZATION_UPDATED":
      allowlisted = {
        previousName: event.metadata.previousName,
        newName: event.metadata.newName,
      };
      break;
    case "OWNERSHIP_TRANSFERRED":
      allowlisted = {
        previousOwnerMemberId: event.metadata.previousOwnerMemberId,
        previousOwnerUserId: event.metadata.previousOwnerUserId,
        previousOwnerNewRole: event.metadata.previousOwnerNewRole,
        newOwnerMemberId: event.metadata.newOwnerMemberId,
        newOwnerUserId: event.metadata.newOwnerUserId,
        newOwnerPreviousRole: event.metadata.newOwnerPreviousRole,
      };
      break;
    case "MEMBER_ROLE_UPDATED":
      allowlisted = {
        targetUserId: event.metadata.targetUserId,
        previousRole: event.metadata.previousRole,
        newRole: event.metadata.newRole,
      };
      break;
    case "MEMBER_STATUS_UPDATED":
      allowlisted = {
        targetUserId: event.metadata.targetUserId,
        previousStatus: event.metadata.previousStatus,
        newStatus: event.metadata.newStatus,
      };
      break;
    case "MEMBER_REMOVED":
      allowlisted = {
        targetUserId: event.metadata.targetUserId,
        removedRole: event.metadata.removedRole,
        removedStatus: event.metadata.removedStatus,
      };
      break;
    case "INVITATION_CREATED":
      allowlisted = {
        email: event.metadata.email,
        role: event.metadata.role,
        expiresAt: event.metadata.expiresAt,
      };
      break;
    case "INVITATION_REVOKED":
      allowlisted = {
        email: event.metadata.email,
        role: event.metadata.role,
      };
      break;
    case "INVITATION_ACCEPTED":
      allowlisted = {
        email: event.metadata.email,
        role: event.metadata.role,
        membershipId: event.metadata.membershipId,
      };
      break;
    case "PROJECT_CREATED":
      allowlisted = {
        name: event.metadata.name,
        status: event.metadata.status,
      };
      break;
    case "PROJECT_UPDATED":
      allowlisted = {
        changedFields: event.metadata.changedFields,
        ...(event.metadata.previousName !== undefined
          ? { previousName: event.metadata.previousName }
          : {}),
        ...(event.metadata.newName !== undefined ? { newName: event.metadata.newName } : {}),
        ...(event.metadata.previousStatus !== undefined
          ? { previousStatus: event.metadata.previousStatus }
          : {}),
        ...(event.metadata.newStatus !== undefined
          ? { newStatus: event.metadata.newStatus }
          : {}),
      };
      break;
    case "PROJECT_ARCHIVED":
      allowlisted = {
        name: event.metadata.name,
        previousStatus: event.metadata.previousStatus,
      };
      break;
  }

  return sanitizeActivityMetadata(allowlisted);
}

/**
 * Public API projection intentionally excludes `ipAddress` and `userAgent`
 * and exposes only minimal actor identity fields (never `passwordHash`).
 */
export const ACTIVITY_LOG_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  action: true,
  entityType: true,
  entityId: true,
  actorType: true,
  metadata: true,
  createdAt: true,
  actor: {
    select: {
      id: true,
      fullName: true,
      email: true,
    },
  },
} as const;

export interface RecordActivityLogInput {
  organizationId: string;
  actorId: string | null;
  actorType?: ActorType;
  event: ActivityEventPayload;
  meta?: RequestMeta;
}

/**
 * Append an audit-log entry using the caller's active transaction client so the
 * mutation and its audit record commit or roll back atomically together.
 */
export async function recordActivityLog(
  tx: Prisma.TransactionClient,
  input: RecordActivityLogInput,
): Promise<void> {
  const metadata = buildAllowlistedMetadata(input.event);

  await tx.activityLog.create({
    data: {
      organizationId: input.organizationId,
      actorId: input.actorId,
      actorType: input.actorType ?? "USER",
      action: input.event.action,
      entityType: input.event.entityType as ActivityEntityType,
      entityId: input.event.entityId,
      metadata,
      ipAddress: input.meta?.ipAddress ?? null,
      userAgent: input.meta?.userAgent ?? null,
    },
    select: { id: true },
  });
}

/**
 * Strictly tenant-scoped, deterministically ordered (`createdAt DESC, id DESC`),
 * paginated reader for organization audit trails.
 */
export async function listOrganizationActivityLogs(
  organizationId: string,
  query: ListActivityLogsQuery,
) {
  const where: Prisma.ActivityLogWhereInput = {
    organizationId,
    ...(query.entityType ? { entityType: query.entityType } : {}),
    ...(query.entityId ? { entityId: query.entityId } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...(query.actorId ? { actorId: query.actorId } : {}),
  };

  const skip = (query.page - 1) * query.limit;

  const [logs, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      select: ACTIVITY_LOG_PUBLIC_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: query.limit,
    }),
    prisma.activityLog.count({ where }),
  ]);

  return {
    logs,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}
