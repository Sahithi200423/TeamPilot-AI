import { Router } from "express";
import {
  createOrganizationController,
  getOrganizationController,
  listMembersController,
  listOrganizationsController,
  removeMemberController,
  transferOwnershipController,
  updateMemberRoleController,
  updateMemberStatusController,
  updateOrganizationController,
} from "../controllers/organization.controller";
import { authRateLimiter } from "../middleware/rateLimit";
import { requireAuth } from "../middleware/requireAuth";
import {
  requireOrganizationAdmin,
  requireOrganizationMember,
  requireOrganizationOwner,
} from "../middleware/requireOrganization";
import { orgActivityLogRouter } from "./activityLog.routes";
import { orgDashboardRouter } from "./dashboard.routes";
import { orgInvitationRouter } from "./invitation.routes";
import { orgProjectRouter } from "./project.routes";

export const organizationRouter = Router();

// Every organization endpoint requires an authenticated active user session
organizationRouter.use(requireAuth);

organizationRouter.get("/", listOrganizationsController);
organizationRouter.post("/", createOrganizationController);

organizationRouter.get("/:orgId", requireOrganizationMember, getOrganizationController);
organizationRouter.patch(
  "/:orgId",
  requireOrganizationMember,
  requireOrganizationOwner,
  updateOrganizationController,
);

organizationRouter.get(
  "/:orgId/members",
  requireOrganizationMember,
  listMembersController,
);
organizationRouter.patch(
  "/:orgId/members/:memberId/role",
  requireOrganizationMember,
  requireOrganizationOwner,
  updateMemberRoleController,
);
organizationRouter.patch(
  "/:orgId/members/:memberId/status",
  requireOrganizationMember,
  requireOrganizationAdmin,
  updateMemberStatusController,
);
organizationRouter.delete(
  "/:orgId/members/:memberId",
  requireOrganizationMember,
  requireOrganizationAdmin,
  removeMemberController,
);

organizationRouter.post(
  "/:orgId/transfer-ownership",
  requireOrganizationMember,
  requireOrganizationOwner,
  authRateLimiter,
  transferOwnershipController,
);

organizationRouter.use("/:orgId/invitations", orgInvitationRouter);
organizationRouter.use("/:orgId/activity-logs", orgActivityLogRouter);
organizationRouter.use("/:orgId/projects", orgProjectRouter);
organizationRouter.use("/:orgId/dashboard", orgDashboardRouter);
