import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import {
  createOrganizationWithOwner,
  getOrganizationById,
  listOrganizationMembers,
  listUserOrganizations,
  removeOrganizationMember,
  transferOrganizationOwnership,
  updateOrganizationById,
  updateOrganizationMemberRole,
  updateOrganizationMemberStatus,
} from "../services/organization.service";
import { extractRequestMeta } from "../services/session.service";
import { HttpError } from "../utils/httpError";
import { uuidSchema } from "../validators/auth.validators";
import {
  createOrganizationSchema,
  transferOwnershipSchema,
  updateMemberRoleSchema,
  updateMemberStatusSchema,
  updateOrganizationSchema,
} from "../validators/organization.validators";

function formatValidationError(error: ZodError) {
  return {
    status: "error" as const,
    message: "Validation failed.",
    errors: error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join(".") : "body",
      message: issue.message,
    })),
  };
}

function parseMemberId(req: Request): string {
  const parsed = uuidSchema.safeParse(req.params.memberId);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid member identifier.");
  }
  return parsed.data;
}

/**
 * GET /api/orgs
 */
export async function listOrganizationsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new HttpError(401, "Authentication required.");
    }

    const organizations = await listUserOrganizations(req.user.id);
    res.status(200).json({ status: "ok", organizations });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orgs
 */
export async function createOrganizationController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new HttpError(401, "Authentication required.");
    }

    const parsed = createOrganizationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const result = await createOrganizationWithOwner(
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );
    res.status(201).json({
      status: "ok",
      organization: result.organization,
      membership: result.membership,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId
 */
export async function getOrganizationController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const organization = await getOrganizationById(req.organization.id);
    res.status(200).json({
      status: "ok",
      organization,
      membership: req.membership,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/orgs/:orgId
 */
export async function updateOrganizationController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = updateOrganizationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const organization = await updateOrganizationById(
      req.organization.id,
      parsed.data,
      req.user?.id,
      extractRequestMeta(req),
    );
    res.status(200).json({ status: "ok", organization });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/members
 */
export async function listMembersController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const members = await listOrganizationMembers(req.organization.id);
    res.status(200).json({ status: "ok", members });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/orgs/:orgId/members/:memberId/role
 */
export async function updateMemberRoleController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const memberId = parseMemberId(req);
    const parsed = updateMemberRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const member = await updateOrganizationMemberRole(
      req.membership,
      req.organization.id,
      memberId,
      parsed.data.role,
      extractRequestMeta(req),
    );
    res.status(200).json({ status: "ok", member });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/orgs/:orgId/members/:memberId/status
 */
export async function updateMemberStatusController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const memberId = parseMemberId(req);
    const parsed = updateMemberStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const member = await updateOrganizationMemberStatus(
      req.membership,
      req.organization.id,
      memberId,
      parsed.data.status,
      extractRequestMeta(req),
    );
    res.status(200).json({ status: "ok", member });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/orgs/:orgId/members/:memberId
 */
export async function removeMemberController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const memberId = parseMemberId(req);
    await removeOrganizationMember(
      req.membership,
      req.organization.id,
      memberId,
      extractRequestMeta(req),
    );
    res.status(200).json({ status: "ok", message: "Member removed successfully." });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orgs/:orgId/transfer-ownership
 */
export async function transferOwnershipController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = transferOwnershipSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const result = await transferOrganizationOwnership(
      req.membership,
      req.organization.id,
      parsed.data,
      extractRequestMeta(req),
    );

    res.status(200).json({
      status: "ok",
      message: "Organization ownership transferred successfully.",
      previousOwner: result.previousOwner,
      newOwner: result.newOwner,
    });
  } catch (err) {
    next(err);
  }
}
