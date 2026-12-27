import { Router } from "express";
import {
  acceptInvitationController,
  createInvitationController,
  listInvitationsController,
  revokeInvitationController,
} from "../controllers/invitation.controller";
import { authRateLimiter } from "../middleware/rateLimit";
import { requireAuth } from "../middleware/requireAuth";
import {
  requireOrganizationAdmin,
  requireOrganizationMember,
} from "../middleware/requireOrganization";

/**
 * Organization-scoped invitation routes mounted under `/api/orgs/:orgId/invitations`.
 * Inherits `requireAuth` from `organizationRouter` and enforces org membership + ADMIN/OWNER.
 */
export const orgInvitationRouter = Router({ mergeParams: true });

orgInvitationRouter.post(
  "/",
  requireOrganizationMember,
  requireOrganizationAdmin,
  authRateLimiter,
  createInvitationController,
);
orgInvitationRouter.get(
  "/",
  requireOrganizationMember,
  requireOrganizationAdmin,
  listInvitationsController,
);
orgInvitationRouter.delete(
  "/:invitationId",
  requireOrganizationMember,
  requireOrganizationAdmin,
  revokeInvitationController,
);

/**
 * Global invitation acceptance route mounted under `/api/invitations`.
 */
export const invitationRouter = Router();

invitationRouter.post("/accept", requireAuth, authRateLimiter, acceptInvitationController);
