import { Prisma, type MemberRole } from "@prisma/client";
import { prisma } from "../config/prisma";
import { recordActivityLog } from "./activityLog.service";
import { PUBLIC_USER_SELECT, type PublicUser } from "./auth.service";
import type { RequestMeta } from "./session.service";
import type { OrganizationMembershipContext } from "../types/express";
import { HttpError } from "../utils/httpError";
import { generateOpaqueToken, hashToken, normalizeEmail } from "../utils/token";
import type { CreateInvitationInput } from "../validators/auth.validators";

const INVITATION_TTL_DAYS = 7;

/**
 * Explicit projection guaranteeing `tokenHash` is NEVER returned in API responses.
 */
export const INVITATION_SELECT = {
  id: true,
  organizationId: true,
  email: true,
  role: true,
  status: true,
  invitedById: true,
  acceptedById: true,
  expiresAt: true,
  acceptedAt: true,
  createdAt: true,
  updatedAt: true,
  invitedBy: {
    select: {
      id: true,
      email: true,
      fullName: true,
    },
  },
} as const;

type AcceptOutcome =
  | {
      ok: true;
      data: {
        invitation: Prisma.InvitationGetPayload<{ select: typeof INVITATION_SELECT }>;
        membership: {
          id: string;
          organizationId: string;
          userId: string;
          role: MemberRole;
          status: string;
          joinedAt: Date;
          user: PublicUser;
        };
      };
    }
  | { ok: false; statusCode: number; message: string };

/**
 * Create a new PENDING organization invitation.
 * - OWNER may invite ADMIN or MEMBER.
 * - ADMIN may invite MEMBER only (403 otherwise).
 * - Rejects emails that already have a membership (ACTIVE or SUSPENDED).
 * - Lazily marks stale expired PENDING invites for this email as EXPIRED before insert.
 * - Duplicate active PENDING invites are rejected by `invitations_org_lower_email_pending_uidx` (409).
 * - Stores ONLY SHA-256 `tokenHash`; returns raw `inviteToken` ONCE for delivery.
 */
export async function createInvitation(
  actor: OrganizationMembershipContext,
  organizationId: string,
  input: CreateInvitationInput,
  meta?: RequestMeta,
) {
  const email = normalizeEmail(input.email);
  const role: Exclude<MemberRole, "OWNER"> = input.role;

  if (actor.role !== "OWNER" && actor.role !== "ADMIN") {
    throw new HttpError(403, "Insufficient organization permissions.");
  }

  if (actor.role === "ADMIN" && role !== "MEMBER") {
    throw new HttpError(403, "ADMIN can only invite regular MEMBER accounts.");
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const inviteToken = generateOpaqueToken(32);
  const tokenHash = hashToken(inviteToken);

  try {
    const invitation = await prisma.$transaction(async (tx) => {
      // Check whether this email already belongs to the organization (case-insensitive)
      const existingMember = await tx.organizationMember.findFirst({
        where: {
          organizationId,
          user: {
            email: { equals: email, mode: "insensitive" },
          },
        },
        select: { id: true, status: true },
      });

      if (existingMember) {
        throw new HttpError(
          409,
          existingMember.status === "SUSPENDED"
            ? "This user already has a suspended membership in the organization."
            : "This user is already a member of the organization.",
        );
      }

      // Mark any expired PENDING invite for the same org + email as EXPIRED
      // so the partial unique index allows creating a fresh invite cleanly.
      await tx.invitation.updateMany({
        where: {
          organizationId,
          email: { equals: email, mode: "insensitive" },
          status: "PENDING",
          expiresAt: { lte: now },
        },
        data: { status: "EXPIRED" },
      });

      const created = await tx.invitation.create({
        data: {
          organizationId,
          email,
          role,
          tokenHash,
          status: "PENDING",
          invitedById: actor.userId,
          expiresAt,
        },
        select: INVITATION_SELECT,
      });

      await recordActivityLog(tx, {
        organizationId,
        actorId: actor.userId,
        event: {
          action: "INVITATION_CREATED",
          entityType: "INVITATION",
          entityId: created.id,
          metadata: {
            email: created.email,
            role: created.role,
            expiresAt: created.expiresAt.toISOString(),
          },
        },
        meta,
      });

      return created;
    });

    // Raw inviteToken is returned ONCE (never stored in DB, never logged).
    // In production with email delivery configured, deliver via email instead.
    return { invitation, inviteToken };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(
        409,
        "A pending invitation already exists for this email in the organization.",
      );
    }
    throw err;
  }
}

/**
 * List invitations belonging strictly to the verified organization.
 * Never returns `tokenHash` or raw tokens.
 */
export async function listOrganizationInvitations(organizationId: string) {
  return prisma.invitation.findMany({
    where: { organizationId },
    select: INVITATION_SELECT,
    orderBy: [{ createdAt: "desc" }],
  });
}

/**
 * Revoke a PENDING invitation scoped strictly by (invitationId, organizationId).
 * - OWNER may revoke any PENDING invitation.
 * - ADMIN may revoke only PENDING MEMBER invitations (403 otherwise).
 * - Cross-tenant or missing IDs return 404.
 */
export async function revokeInvitation(
  actor: OrganizationMembershipContext,
  organizationId: string,
  invitationId: string,
  meta?: RequestMeta,
) {
  if (actor.role !== "OWNER" && actor.role !== "ADMIN") {
    throw new HttpError(403, "Insufficient organization permissions.");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.invitation.findFirst({
      where: { id: invitationId, organizationId },
      select: { id: true, role: true, status: true },
    });

    if (!existing) {
      throw new HttpError(404, "Invitation not found.");
    }

    if (actor.role === "ADMIN" && existing.role !== "MEMBER") {
      throw new HttpError(403, "ADMIN can only revoke MEMBER invitations.");
    }

    if (existing.status !== "PENDING") {
      throw new HttpError(409, "Only pending invitations can be revoked.");
    }

    const updated = await tx.invitation.update({
      where: { id: existing.id },
      data: { status: "REVOKED" },
      select: INVITATION_SELECT,
    });

    await recordActivityLog(tx, {
      organizationId,
      actorId: actor.userId,
      event: {
        action: "INVITATION_REVOKED",
        entityType: "INVITATION",
        entityId: updated.id,
        metadata: {
          email: updated.email,
          role: updated.role,
        },
      },
      meta,
    });

    return updated;
  });
}

/**
 * Securely accept an invitation by raw opaque token:
 * - Looks up by SHA-256 `tokenHash`.
 * - Rejects missing/inactive-org/revoked/already-accepted invites.
 * - Commits status = EXPIRED if past `expiresAt` before throwing 410.
 * - Verifies authenticated user's normalized email matches invitation email.
 * - Rejects existing ACTIVE (409) or SUSPENDED (403) memberships without consuming invite.
 * - Uses atomic conditional `updateMany` to prevent concurrent double-accept races.
 */
export async function acceptInvitation(
  user: PublicUser,
  rawToken: string,
  meta?: RequestMeta,
) {
  const tokenHash = hashToken(rawToken);
  const userEmail = normalizeEmail(user.email);
  const now = new Date();

  let outcome: AcceptOutcome;

  try {
    outcome = await prisma.$transaction<AcceptOutcome>(async (tx) => {
      const existing = await tx.invitation.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          organizationId: true,
          email: true,
          role: true,
          status: true,
          invitedById: true,
          expiresAt: true,
          organization: {
            select: { id: true, isActive: true, deletedAt: true },
          },
        },
      });

      if (
        !existing ||
        !existing.organization.isActive ||
        existing.organization.deletedAt !== null
      ) {
        return { ok: false, statusCode: 404, message: "Invitation not found." };
      }

      if (existing.status === "REVOKED") {
        return { ok: false, statusCode: 410, message: "Invitation has been revoked." };
      }

      if (existing.status === "ACCEPTED") {
        return { ok: false, statusCode: 409, message: "Invitation has already been accepted." };
      }

      if (existing.status === "EXPIRED") {
        return { ok: false, statusCode: 410, message: "Invitation has expired." };
      }

      if (existing.expiresAt <= now) {
        await tx.invitation.updateMany({
          where: { id: existing.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });
        return { ok: false, statusCode: 410, message: "Invitation has expired." };
      }

      // Verify invited email ownership against authenticated account
      if (normalizeEmail(existing.email) !== userEmail) {
        return {
          ok: false,
          statusCode: 403,
          message: "This invitation was issued for a different email address.",
        };
      }

      // Do not overwrite an existing membership or bypass suspension
      const existingMember = await tx.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: existing.organizationId,
            userId: user.id,
          },
        },
        select: { id: true, status: true },
      });

      if (existingMember) {
        if (existingMember.status === "SUSPENDED") {
          return {
            ok: false,
            statusCode: 403,
            message: "Your membership in this organization is suspended.",
          };
        }
        return {
          ok: false,
          statusCode: 409,
          message: "You are already a member of this organization.",
        };
      }

      // Atomic conditional claim guarantees only ONE concurrent acceptance succeeds
      const claimed = await tx.invitation.updateMany({
        where: {
          id: existing.id,
          status: "PENDING",
          expiresAt: { gt: now },
        },
        data: {
          status: "ACCEPTED",
          acceptedById: user.id,
          acceptedAt: now,
        },
      });

      if (claimed.count !== 1) {
        return {
          ok: false,
          statusCode: 409,
          message: "Invitation has already been accepted or revoked.",
        };
      }

      const invitation = await tx.invitation.findUniqueOrThrow({
        where: { id: existing.id },
        select: INVITATION_SELECT,
      });

      const membership = await tx.organizationMember.create({
        data: {
          organizationId: existing.organizationId,
          userId: user.id,
          role: existing.role,
          status: "ACTIVE",
          invitedById: existing.invitedById,
        },
        select: {
          id: true,
          organizationId: true,
          userId: true,
          role: true,
          status: true,
          joinedAt: true,
          user: {
            select: PUBLIC_USER_SELECT,
          },
        },
      });

      await recordActivityLog(tx, {
        organizationId: existing.organizationId,
        actorId: user.id,
        event: {
          action: "INVITATION_ACCEPTED",
          entityType: "INVITATION",
          entityId: invitation.id,
          metadata: {
            email: invitation.email,
            role: membership.role,
            membershipId: membership.id,
          },
        },
        meta,
      });

      return { ok: true, data: { invitation, membership } };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "You are already a member of this organization.");
    }
    throw err;
  }

  if (!outcome.ok) {
    throw new HttpError(outcome.statusCode, outcome.message);
  }

  return outcome.data;
}
