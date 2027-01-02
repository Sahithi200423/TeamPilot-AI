import { Router } from "express";
import {
  archiveTaskController,
  createTaskController,
  getTaskController,
  listTasksController,
  updateTaskController,
} from "../controllers/task.controller";
import {
  requireOrganizationAdmin,
  requireOrganizationMember,
} from "../middleware/requireOrganization";
import { orgCommentRouter } from "./comment.routes";

/**
 * Organization- and project-scoped task routes mounted under
 * `/api/orgs/:orgId/projects/:projectId/tasks`.
 * Inherits `requireAuth` from `organizationRouter`.
 * - OWNER, ADMIN, MEMBER: create, list, view, update/assign/change status
 * - OWNER, ADMIN only: archive
 */
export const orgTaskRouter = Router({ mergeParams: true });

orgTaskRouter.post("/", requireOrganizationMember, createTaskController);
orgTaskRouter.get("/", requireOrganizationMember, listTasksController);
orgTaskRouter.get("/:taskId", requireOrganizationMember, getTaskController);
orgTaskRouter.patch("/:taskId", requireOrganizationMember, updateTaskController);
orgTaskRouter.post(
  "/:taskId/archive",
  requireOrganizationMember,
  requireOrganizationAdmin,
  archiveTaskController,
);

orgTaskRouter.use("/:taskId/comments", orgCommentRouter);
