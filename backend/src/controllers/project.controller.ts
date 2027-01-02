import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import {
  archiveOrganizationProject,
  createProject,
  getOrganizationProjectById,
  listOrganizationProjects,
  updateOrganizationProject,
} from "../services/project.service";
import { extractRequestMeta } from "../services/session.service";
import { HttpError } from "../utils/httpError";
import { uuidSchema } from "../validators/auth.validators";
import {
  createProjectSchema,
  listProjectsQuerySchema,
  updateProjectSchema,
} from "../validators/project.validators";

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

/**
 * POST /api/orgs/:orgId/projects
 */
export async function createProjectController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "body"));
      return;
    }

    const project = await createProject(
      req.organization.id,
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );

    res.status(201).json({ status: "ok", project });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/projects
 */
export async function listProjectsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = listProjectsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "query"));
      return;
    }

    const result = await listOrganizationProjects(req.organization.id, parsed.data);
    res.status(200).json({
      status: "ok",
      projects: result.projects,
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/projects/:projectId
 */
export async function getProjectController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const project = await getOrganizationProjectById(req.organization.id, projectId);
    res.status(200).json({ status: "ok", project });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/orgs/:orgId/projects/:projectId
 */
export async function updateProjectController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const parsed = updateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "body"));
      return;
    }

    const project = await updateOrganizationProject(
      req.organization.id,
      projectId,
      req.user.id,
      parsed.data,
      extractRequestMeta(req),
    );
    res.status(200).json({ status: "ok", project });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orgs/:orgId/projects/:projectId/archive
 */
export async function archiveProjectController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const projectId = parseProjectId(req);
    const project = await archiveOrganizationProject(
      req.organization.id,
      projectId,
      req.user.id,
      extractRequestMeta(req),
    );
    res.status(200).json({
      status: "ok",
      message: "Project archived successfully.",
      project,
    });
  } catch (err) {
    next(err);
  }
}
