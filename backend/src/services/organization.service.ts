import crypto from "node:crypto";
import { Prisma, type MemberRole, type MemberStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import type { OrganizationMembershipContext } from "../types/express";
import { HttpError } from "../utils/httpError";
import { verifyPassword } from "../utils/password";
import type {
  CreateOrganizationInput,
  TransferOwnershipInput,
  UpdateOrganizationInput,
} from "../validators/organization.validators";
import { recordActivityLog } from "./activityLog.service";
import { PUBLIC_USER_SELECT } from "./auth.service";
import type { RequestMeta } from "./session.service";

const ORG_SELECT = {
  id: true,
  name: true,
  slug: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const MEMBER_SELECT = {
  id: true,
  organizationId: true,
  userId: true,
  role: true,
  status: true,
  joinedAt: true,
  createdAt: true,
  updatedAt: true,
  user: {
    select: PUBLIC_USER_SELECT,
  },
} as const;

function buildSlugFromName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  const prefix = base.length >= 2 ? base : "org";
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${prefix}-${suffix}`;
}

/**
 * Acquires a row-level lock on the parent Organization row inside a transaction.
 * This serializes concurrent OWNER demotions, suspensions, and removals so an
 * organization can never end up with zero active OWNERs.
 */
async function lockOrganizationRow(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM organizations
    WHERE id = ${organizationId}::uuid
      AND is_active = true
      AND deleted_at IS NULL
    FOR UPDATE
  `;

  if (rows.length !== 1) {
    throw new HttpError(404, "Organization not found.");
  }
}

async function assertNotLastActiveOwner(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  const activeOwnerCount = await tx.organizationMember.count({
    where: {
      organizationId,
      role: "OWNER",
      status: "ACTIVE",
    },
  });

  if (activeOwnerCount <= 1) {
    throw new HttpError(
      409,
      "Cannot remove, suspend, or demote the last active OWNER of the organization.",
    );
  }
}

/**
 * List only active organizations where the caller holds an ACTIVE membership.
 */
export async function listUserOrganizations(userId: string) {
  const memberships = await prisma.organizationMember.findMany({
    where: {
      userId,
      status: "ACTIVE",
      organization: {
        isActive: true,
        deletedAt: null,
      },
    },
    select: {
      id: true,
      role: true,
      status: true,
      joinedAt: true,
      organization: {
        select: ORG_SELECT,
      },
    },
    orderBy: {
      joinedAt: "desc",
    },
  });

  return memberships.map((m) => ({
    ...m.organization,
    membership: {
      id: m.id,
      role: m.role,
      status: m.status,
      joinedAt: m.joinedAt,
    },
  }));
}

/**
 * Atomically create an organization and assign its creator as the initial OWNER.
 */
export async function createOrganizationWithOwner(
  creatorUserId: string,
  input: CreateOrganizationInput,
  meta?: RequestMeta,
) {
  const slug = input.slug ?? buildSlugFromName(input.name);

  try {
    return await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.create({
        data: {
          name: input.name,
          slug,
        },
        select: ORG_SELECT,
      });

      const membership = await tx.organizationMember.create({
        data: {
          organizationId: organization.id,
          userId: creatorUserId,
          role: "OWNER",
          status: "ACTIVE",
        },
        select: MEMBER_SELECT,
      });

      await recordActivityLog(tx, {
        organizationId: organization.id,
        actorId: creatorUserId,
        event: {
          action: "ORGANIZATION_CREATED",
          entityType: "ORGANIZATION",
          entityId: organization.id,
          metadata: {
            name: organization.name,
            slug: organization.slug,
          },
        },
        meta,
      });

      return { organization, membership };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "An organization with this slug already exists.");
    }
    throw err;
  }
}

export async function getOrganizationById(organizationId: string) {
  const organization = await prisma.organization.findFirst({
    where: {
      id: organizationId,
      isActive: true,
      deletedAt: null,
    },
    select: ORG_SELECT,
  });

  if (!organization) {
    throw new HttpError(404, "Organization not found.");
  }

  return organization;
}

export async function updateOrganizationById(
  organizationId: string,
  input: UpdateOrganizationInput,
  actorUserId?: string,
  meta?: RequestMeta,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.organization.findFirst({
      where: { id: organizationId, isActive: true, deletedAt: null },
      select: ORG_SELECT,
    });

    if (!existing) {
      throw new HttpError(404, "Organization not found.");
    }

    // No-op suppression: do not emit an audit log if nothing changed
    if (existing.name === input.name) {
      return existing;
    }

    const updated = await tx.organization.update({
      where: { id: organizationId },
      data: { name: input.name },
      select: ORG_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actorUserId ?? null,
      event: {
        action: "ORGANIZATION_UPDATED",
        entityType: "ORGANIZATION",
        entityId: organizationId,
        metadata: {
          previousName: existing.name,
          newName: updated.name,
        },
      },
      meta,
    });

    return updated;
  });
}

export async function listOrganizationMembers(organizationId: string) {
  return prisma.organizationMember.findMany({
    where: { organizationId },
    select: MEMBER_SELECT,
    orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
  });
}

/**
 * Update a member's role (ADMIN or MEMBER only).
 * Restricted to OWNER callers; protects against demoting the last active OWNER.
 */
export async function updateOrganizationMemberRole(
  actor: OrganizationMembershipContext,
  organizationId: string,
  memberId: string,
  newRole: Exclude<MemberRole, "OWNER">,
  meta?: RequestMeta,
) {
  if (actor.role !== "OWNER") {
    throw new HttpError(403, "Only an OWNER can change member roles.");
  }

  return prisma.$transaction(
    async (tx) => {
      await lockOrganizationRow(tx, organizationId);

      const target = await tx.organizationMember.findFirst({
        where: { id: memberId, organizationId },
        select: { id: true, userId: true, role: true, status: true },
      });

      if (!target) {
        throw new HttpError(404, "Organization member not found.");
      }

      // No-op suppression: skip update and audit log if role is unchanged
      if (target.role === newRole) {
        return tx.organizationMember.findUniqueOrThrow({
          where: { id: target.id },
          select: MEMBER_SELECT,
        });
      }

      if (target.role === "OWNER" && target.status === "ACTIVE") {
        await assertNotLastActiveOwner(tx, organizationId);
      }

      const updated = await tx.organizationMember.update({
        where: { id: target.id },
        data: { role: newRole },
        select: MEMBER_SELECT,
      });

      await recordActivityLog(tx, {
        organizationId,
        actorId: actor.userId,
        event: {
          action: "MEMBER_ROLE_UPDATED",
          entityType: "MEMBER",
          entityId: target.id,
          metadata: {
            targetUserId: target.userId,
            previousRole: target.role,
            newRole: updated.role,
          },
        },
        meta,
      });

      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/**
 * Suspend or reactivate an organization member.
 * - ADMIN can only manage regular MEMBER accounts.
 * - Never allows suspending the last active OWNER (returns 409).
 */
export async function updateOrganizationMemberStatus(
  actor: OrganizationMembershipContext,
  organizationId: string,
  memberId: string,
  newStatus: MemberStatus,
  meta?: RequestMeta,
) {
  if (actor.role !== "OWNER" && actor.role !== "ADMIN") {
    throw new HttpError(403, "Insufficient organization permissions.");
  }

  return prisma.$transaction(
    async (tx) => {
      await lockOrganizationRow(tx, organizationId);

      const target = await tx.organizationMember.findFirst({
        where: { id: memberId, organizationId },
        select: { id: true, userId: true, role: true, status: true },
      });

      if (!target) {
        throw new HttpError(404, "Organization member not found.");
      }

      if (actor.role === "ADMIN" && target.role !== "MEMBER") {
        throw new HttpError(403, "ADMIN can only manage regular MEMBER accounts.");
      }

      // No-op suppression: skip update and audit log if status is unchanged
      if (target.status === newStatus) {
        return tx.organizationMember.findUniqueOrThrow({
          where: { id: target.id },
          select: MEMBER_SELECT,
        });
      }

      if (
        target.role === "OWNER" &&
        target.status === "ACTIVE" &&
        newStatus === "SUSPENDED"
      ) {
        await assertNotLastActiveOwner(tx, organizationId);
      }

      const updated = await tx.organizationMember.update({
        where: { id: target.id },
        data: { status: newStatus },
        select: MEMBER_SELECT,
      });

      await recordActivityLog(tx, {
        organizationId,
        actorId: actor.userId,
        event: {
          action: "MEMBER_STATUS_UPDATED",
          entityType: "MEMBER",
          entityId: target.id,
          metadata: {
            targetUserId: target.userId,
            previousStatus: target.status,
            newStatus: updated.status,
          },
        },
        meta,
      });

      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/**
 * Remove a member from the organization.
 * - ADMIN can only remove regular MEMBER accounts.
 * - Never allows removing the last active OWNER (returns 409).
 */
export async function removeOrganizationMember(
  actor: OrganizationMembershipContext,
  organizationId: string,
  memberId: string,
  meta?: RequestMeta,
): Promise<void> {
  if (actor.role !== "OWNER" && actor.role !== "ADMIN") {
    throw new HttpError(403, "Insufficient organization permissions.");
  }

  await prisma.$transaction(
    async (tx) => {
      await lockOrganizationRow(tx, organizationId);

      const target = await tx.organizationMember.findFirst({
        where: { id: memberId, organizationId },
        select: { id: true, userId: true, role: true, status: true },
      });

      if (!target) {
        throw new HttpError(404, "Organization member not found.");
      }

      if (actor.role === "ADMIN" && target.role !== "MEMBER") {
        throw new HttpError(403, "ADMIN can only remove regular MEMBER accounts.");
      }

      if (target.role === "OWNER" && target.status === "ACTIVE") {
        await assertNotLastActiveOwner(tx, organizationId);
      }

      await tx.organizationMember.delete({
        where: { id: target.id },
      });

      await recordActivityLog(tx, {
        organizationId,
        actorId: actor.userId,
        event: {
          action: "MEMBER_REMOVED",
          entityType: "MEMBER",
          entityId: target.id,
          metadata: {
            targetUserId: target.userId,
            removedRole: target.role,
            removedStatus: target.status,
          },
        },
        meta,
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/**
 * Explicitly transfer organization OWNER role from the current active OWNER
 * to another active member inside the same organization.
 *
 * Security design:
 * 1. Verifies the caller's `currentPassword` (Argon2id) BEFORE acquiring DB row lock.
 * 2. Locks the parent Organization row (`FOR UPDATE`) to serialize concurrent transfers/changes.
 * 3. Re-verifies caller's ACTIVE + OWNER status inside the lock (defeats stale RBAC races).
 * 4. Validates target belongs to same org, is not self, is ACTIVE, user is active, and is not already OWNER.
 * 5. Atomically swaps both roles and records OWNERSHIP_TRANSFERRED inside the same transaction.
 */
export async function transferOrganizationOwnership(
  actor: OrganizationMembershipContext,
  organizationId: string,
  input: TransferOwnershipInput,
  meta?: RequestMeta,
) {
  if (actor.role !== "OWNER") {
    throw new HttpError(403, "Only an OWNER can transfer organization ownership.");
  }

  // Re-authenticate BEFORE opening the transaction / holding FOR UPDATE lock
  const actorUser = await prisma.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, passwordHash: true, isActive: true },
  });

  if (!actorUser || !actorUser.isActive) {
    throw new HttpError(401, "Invalid password.");
  }

  const isPasswordValid = await verifyPassword(actorUser.passwordHash, input.currentPassword);
  if (!isPasswordValid) {
    throw new HttpError(401, "Invalid password.");
  }

  return prisma.$transaction(
    async (tx) => {
      await lockOrganizationRow(tx, organizationId);

      // Re-verify caller inside the lock (protects against concurrent demotion/removal/transfer)
      const freshActor = await tx.organizationMember.findFirst({
        where: { id: actor.id, organizationId },
        select: { id: true, userId: true, role: true, status: true },
      });

      if (!freshActor || freshActor.status !== "ACTIVE" || freshActor.role !== "OWNER") {
        throw new HttpError(403, "Only an active OWNER can transfer organization ownership.");
      }

      // Fetch target strictly scoped by organizationId (prevents cross-tenant IDOR)
      const target = await tx.organizationMember.findFirst({
        where: { id: input.targetMemberId, organizationId },
        select: {
          id: true,
          userId: true,
          role: true,
          status: true,
          user: {
            select: { isActive: true },
          },
        },
      });

      if (!target) {
        throw new HttpError(404, "Organization member not found.");
      }

      if (target.id === freshActor.id) {
        throw new HttpError(400, "Cannot transfer ownership to yourself.");
      }

      if (target.status !== "ACTIVE") {
        throw new HttpError(409, "Cannot transfer ownership to a suspended member.");
      }

      if (!target.user.isActive) {
        throw new HttpError(409, "Cannot transfer ownership to an inactive user account.");
      }

      if (target.role === "OWNER") {
        throw new HttpError(409, "Target member is already an OWNER.");
      }

      const newOwner = await tx.organizationMember.update({
        where: { id: target.id },
        data: { role: "OWNER" },
        select: MEMBER_SELECT,
      });

      const previousOwner = await tx.organizationMember.update({
        where: { id: freshActor.id },
        data: { role: input.previousOwnerRole },
        select: MEMBER_SELECT,
      });

      await recordActivityLog(tx, {
        organizationId,
        actorId: freshActor.userId,
        event: {
          action: "OWNERSHIP_TRANSFERRED",
          entityType: "ORGANIZATION",
          entityId: organizationId,
          metadata: {
            previousOwnerMemberId: freshActor.id,
            previousOwnerUserId: freshActor.userId,
            previousOwnerNewRole: input.previousOwnerRole,
            newOwnerMemberId: target.id,
            newOwnerUserId: target.userId,
            newOwnerPreviousRole: target.role,
          },
        },
        meta,
      });

      return { previousOwner, newOwner };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}
