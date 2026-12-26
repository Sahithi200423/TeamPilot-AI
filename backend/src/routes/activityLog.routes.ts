import { Router } from "express";
import { listActivityLogsController } from "../controllers/activityLog.controller";
import {
  requireOrganizationAdmin,
  requireOrganizationMember,
} from "../middleware/requireOrganization";

/**
 * Read-only, append-only audit trail router mounted under `/api/orgs/:orgId/activity-logs`.
 * Inherits `requireAuth` from `organizationRouter` and restricts access to OWNER and ADMIN.
 */
export const orgActivityLogRouter = Router({ mergeParams: true });

orgActivityLogRouter.get(
  "/",
  requireOrganizationMember,
  requireOrganizationAdmin,
  listActivityLogsController,
);
