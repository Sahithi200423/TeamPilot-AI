import type { MemberRole } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { uuidSchema } from "../validators/auth.validators";

/**
 * Verifies the authenticated user belongs to `:orgId` with an ACTIVE membership
 * inside an active, non-deleted organization.
 *
 * - Must run AFTER Stage 4 `requireAuth`.
 * - Returns 400 on malformed UUIDs.
 * - Returns 404 for nonexistent, inactive, or deleted orgs AND for non-members
 *   (prevents organization UUID enumeration).
 * - Returns 403 for SUSPENDED memberships.
 */
export async function requireOrganizationMember(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new HttpError(401, "Authentication required.");
    }

    const parsedOrgId = uuidSchema.safeParse(req.params.orgId);
    if (!parsedOrgId.success) {
      throw new HttpError(400, "Invalid organization identifier.");
    }

    const organizationId = parsedOrgId.data;

    const membership = await prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: req.user.id,
        },
      },
      select: {
        id: true,
        organizationId: true,
        userId: true,
        role: true,
        status: true,
        organization: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
            deletedAt: true,
          },
        },
      },
    });

    if (
      !membership ||
      !membership.organization.isActive ||
      membership.organization.deletedAt !== null
    ) {
      throw new HttpError(404, "Organization not found.");
    }

    if (membership.status !== "ACTIVE") {
      throw new HttpError(403, "Organization membership is suspended.");
    }

    req.organization = {
      id: membership.organization.id,
      name: membership.organization.name,
      slug: membership.organization.slug,
      isActive: membership.organization.isActive,
    };
    req.membership = {
      id: membership.id,
      organizationId: membership.organizationId,
      userId: membership.userId,
      role: membership.role,
      status: membership.status,
    };

    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Factory middleware enforcing that the verified membership holds one of `allowedRoles`.
 * Fail-closed if `requireOrganizationMember` was not run first.
 */
export function requireOrganizationRole(...allowedRoles: MemberRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.membership) {
      next(new HttpError(403, "Organization membership required."));
      return;
    }

    if (!allowedRoles.includes(req.membership.role)) {
      next(new HttpError(403, "Insufficient organization permissions."));
      return;
    }

    next();
  };
}

export const requireOrganizationOwner = requireOrganizationRole("OWNER");
export const requireOrganizationAdmin = requireOrganizationRole("OWNER", "ADMIN");
