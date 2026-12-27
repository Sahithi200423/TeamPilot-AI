import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import {
  acceptInvitation,
  createInvitation,
  listOrganizationInvitations,
  revokeInvitation,
} from "../services/invitation.service";
import { extractRequestMeta } from "../services/session.service";
import { HttpError } from "../utils/httpError";
import {
  createInvitationSchema,
  inviteTokenSchema,
  uuidSchema,
} from "../validators/auth.validators";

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

/**
 * POST /api/orgs/:orgId/invitations
 */
export async function createInvitationController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = createInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const { invitation, inviteToken } = await createInvitation(
      req.membership,
      req.organization.id,
      parsed.data,
      extractRequestMeta(req),
    );

    res.status(201).json({
      status: "ok",
      invitation,
      inviteToken,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/invitations
 */
export async function listInvitationsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const invitations = await listOrganizationInvitations(req.organization.id);
    res.status(200).json({ status: "ok", invitations });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/orgs/:orgId/invitations/:invitationId
 */
export async function revokeInvitationController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.membership) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsedId = uuidSchema.safeParse(req.params.invitationId);
    if (!parsedId.success) {
      throw new HttpError(400, "Invalid invitation identifier.");
    }

    const invitation = await revokeInvitation(
      req.membership,
      req.organization.id,
      parsedId.data,
      extractRequestMeta(req),
    );

    res.status(200).json({
      status: "ok",
      message: "Invitation revoked successfully.",
      invitation,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/invitations/accept
 */
export async function acceptInvitationController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new HttpError(401, "Authentication required.");
    }

    const parsed = inviteTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const result = await acceptInvitation(
      req.user,
      parsed.data.token,
      extractRequestMeta(req),
    );
    res.status(200).json({
      status: "ok",
      message: "Invitation accepted successfully.",
      invitation: result.invitation,
      membership: result.membership,
    });
  } catch (err) {
    next(err);
  }
}
