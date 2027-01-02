import { Router } from "express";
import {
  archiveProjectController,
  createProjectController,
  getProjectController,
  listProjectsController,
  updateProjectController,
} from "../controllers/project.controller";
import {
  requireOrganizationAdmin,
  requireOrganizationMember,
} from "../middleware/requireOrganization";
import { orgTaskRouter } from "./task.routes";

/**
 * Organization-scoped project routes mounted under `/api/orgs/:orgId/projects`.
 * Inherits `requireAuth` from `organizationRouter`.
 * - OWNER, ADMIN, MEMBER: create, list, view, update
 * - OWNER, ADMIN only: archive
 */
export const orgProjectRouter = Router({ mergeParams: true });

orgProjectRouter.post("/", requireOrganizationMember, createProjectController);
orgProjectRouter.get("/", requireOrganizationMember, listProjectsController);
orgProjectRouter.get("/:projectId", requireOrganizationMember, getProjectController);
orgProjectRouter.patch("/:projectId", requireOrganizationMember, updateProjectController);
orgProjectRouter.post(
  "/:projectId/archive",
  requireOrganizationMember,
  requireOrganizationAdmin,
  archiveProjectController,
);

orgProjectRouter.use("/:projectId/tasks", orgTaskRouter);
