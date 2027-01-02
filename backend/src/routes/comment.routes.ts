import { Router } from "express";
import {
  createCommentController,
  deleteCommentController,
  getCommentController,
  listCommentsController,
  updateCommentController,
} from "../controllers/comment.controller";
import { requireOrganizationMember } from "../middleware/requireOrganization";

/**
 * Organization-, project-, and task-scoped comment routes mounted under
 * `/api/orgs/:orgId/projects/:projectId/tasks/:taskId/comments`.
 * Inherits `requireAuth` from `organizationRouter`.
 *
 * Fine-grained authorship and moderation checks are re-verified inside
 * database transactions in `comment.service.ts`:
 * - OWNER, ADMIN, MEMBER: create, list, view, edit own, soft-delete own
 * - OWNER, ADMIN: additionally soft-delete others' comments for moderation
 * - OWNER, ADMIN: CANNOT edit another user's comment (403)
 */
export const orgCommentRouter = Router({ mergeParams: true });

orgCommentRouter.post("/", requireOrganizationMember, createCommentController);
orgCommentRouter.get("/", requireOrganizationMember, listCommentsController);
orgCommentRouter.get("/:commentId", requireOrganizationMember, getCommentController);
orgCommentRouter.patch("/:commentId", requireOrganizationMember, updateCommentController);
orgCommentRouter.delete("/:commentId", requireOrganizationMember, deleteCommentController);
