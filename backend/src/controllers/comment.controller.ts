import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import {
  createComment,
  getTaskCommentById,
  listTaskComments,
  softDeleteTaskComment,
  updateTaskComment,
} from "../services/comment.service";
import { extractRequestMeta } from "../services/session.service";
import { HttpError } from "../utils/httpError";
import {
  createCommentSchema,
  listCommentsQuerySchema,
  normalizedCommentUuidSchema,
  updateCommentSchema,
} from "../validators/comment.validators";

function formatValidationError(error: ZodError, defaultField: string) {
  return {
    status: "error" as const,
    message: "Validation failed.",
    errors: error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join(".") : defaultField,
      message: issue.message,
    })),
  };
}

function parseUuidParam(raw: unknown, label: string): string {
  const parsed = normalizedCommentUuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, `Invalid ${label} identifier.`);
  }
  return parsed.data;
}

/**
 * POST /api/orgs/:orgId/projects/:projectId/tasks/:taskId/comments
 */
export async function createCommentController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseUuidParam(req.params.projectId, "project");
    const taskId = parseUuidParam(req.params.taskId, "task");
    const parsed = createCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "body"));
      return;
    }

    const comment = await createComment(
      req.organization.id,
      projectId,
      taskId,
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );

    res.status(201).json({ status: "ok", comment });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/projects/:projectId/tasks/:taskId/comments
 */
export async function listCommentsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseUuidParam(req.params.projectId, "project");
    const taskId = parseUuidParam(req.params.taskId, "task");
    const parsed = listCommentsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "query"));
      return;
    }

    const result = await listTaskComments(
      req.organization.id,
      projectId,
      taskId,
      parsed.data,
    );

    res.status(200).json({
      status: "ok",
      comments: result.comments,
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/projects/:projectId/tasks/:taskId/comments/:commentId
 */
export async function getCommentController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseUuidParam(req.params.projectId, "project");
    const taskId = parseUuidParam(req.params.taskId, "task");
    const commentId = parseUuidParam(req.params.commentId, "comment");

    const comment = await getTaskCommentById(
      req.organization.id,
      projectId,
      taskId,
      commentId,
    );

    res.status(200).json({ status: "ok", comment });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/orgs/:orgId/projects/:projectId/tasks/:taskId/comments/:commentId
 */
export async function updateCommentController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseUuidParam(req.params.projectId, "project");
    const taskId = parseUuidParam(req.params.taskId, "task");
    const commentId = parseUuidParam(req.params.commentId, "comment");
    const parsed = updateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "body"));
      return;
    }

    const comment = await updateTaskComment(
      req.organization.id,
      projectId,
      taskId,
      commentId,
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );

    res.status(200).json({ status: "ok", comment });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/orgs/:orgId/projects/:projectId/tasks/:taskId/comments/:commentId
 * Performs soft deletion only (sets `deletedAt`). Never returns deleted body.
 */
export async function deleteCommentController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseUuidParam(req.params.projectId, "project");
    const taskId = parseUuidParam(req.params.taskId, "task");
    const commentId = parseUuidParam(req.params.commentId, "comment");

    const result = await softDeleteTaskComment(
      req.organization.id,
      projectId,
      taskId,
      commentId,
      req.user.id,
      extractRequestMeta(req),
    );

    res.status(200).json({
      status: "ok",
      message: "Comment deleted successfully.",
      commentId: result.commentId,
      deletedAt: result.deletedAt,
    });
  } catch (err) {
    next(err);
  }
}
