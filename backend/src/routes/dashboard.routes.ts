import { Router } from "express";
import {
  getDashboardOverviewController,
  getDashboardProjectsController,
  getDashboardWorkloadController,
} from "../controllers/dashboard.controller";
import {
  requireOrganizationAdmin,
  requireOrganizationMember,
} from "../middleware/requireOrganization";

/**
 * Organization-scoped read-only dashboard analytics routes mounted under
 * `/api/orgs/:orgId/dashboard`. Inherits `requireAuth` from `organizationRouter`.
 *
 * - OWNER, ADMIN: overview, projects, workload
 * - MEMBER: overview, projects (workload returns 403)
 * - Recent activity reuses existing `GET /api/orgs/:orgId/activity-logs`
 */
export const orgDashboardRouter = Router({ mergeParams: true });

orgDashboardRouter.get(
  "/overview",
  requireOrganizationMember,
  getDashboardOverviewController,
);
orgDashboardRouter.get(
  "/projects",
  requireOrganizationMember,
  getDashboardProjectsController,
);
orgDashboardRouter.get(
  "/workload",
  requireOrganizationMember,
  requireOrganizationAdmin,
  getDashboardWorkloadController,
);
