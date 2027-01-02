import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import { extractRequestMeta } from "../services/session.service";
import {
  archiveProjectTask,
  createTask,
  getProjectTaskById,
  listProjectTasks,
  updateProjectTask,
} from "../services/task.service";
import { HttpError } from "../utils/httpError";
import { uuidSchema } from "../validators/auth.validators";
import {
  createTaskSchema,
  listTasksQuerySchema,
  updateTaskSchema,
} from "../validators/task.validators";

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

function parseProjectId(req: Request): string {
  const parsed = uuidSchema.safeParse(req.params.projectId);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid project identifier.");
  }
  return parsed.data;
}

function parseTaskId(req: Request): string {
  const parsed = uuidSchema.safeParse(req.params.taskId);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid task identifier.");
  }
  return parsed.data;
}

/**
 * POST /api/orgs/:orgId/projects/:projectId/tasks
 */
export async function createTaskController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "body"));
      return;
    }

    const task = await createTask(
      req.organization.id,
      projectId,
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );

    res.status(201).json({ status: "ok", task });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/projects/:projectId/tasks
 */
export async function listTasksController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const parsed = listTasksQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "query"));
      return;
    }

    const result = await listProjectTasks(req.organization.id, projectId, parsed.data);
    res.status(200).json({
      status: "ok",
      tasks: result.tasks,
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/projects/:projectId/tasks/:taskId
 */
export async function getTaskController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const taskId = parseTaskId(req);
    const task = await getProjectTaskById(req.organization.id, projectId, taskId);
    res.status(200).json({ status: "ok", task });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/orgs/:orgId/projects/:projectId/tasks/:taskId
 */
export async function updateTaskController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const taskId = parseTaskId(req);
    const parsed = updateTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "body"));
      return;
    }

    const task = await updateProjectTask(
      req.organization.id,
      projectId,
      taskId,
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );
    res.status(200).json({ status: "ok", task });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orgs/:orgId/projects/:projectId/tasks/:taskId/archive
 */
export async function archiveTaskController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const taskId = parseTaskId(req);
    const task = await archiveProjectTask(
      req.organization.id,
      projectId,
      taskId,
      req.user.id,
      extractRequestMeta(req),
    );
    res.status(200).json({
      status: "ok",
      message: "Task archived successfully.",
      task,
    });
  } catch (err) {
    next(err);
  }
}
