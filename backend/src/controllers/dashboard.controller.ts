import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import {
  getDashboardOverview,
  getDashboardProjects,
  getDashboardWorkload,
} from "../services/dashboard.service";
import { HttpError } from "../utils/httpError";
import {
  dashboardProjectsQuerySchema,
  dashboardWorkloadQuerySchema,
} from "../validators/dashboard.validators";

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

/**
 * GET /api/orgs/:orgId/dashboard/overview
 */
export async function getDashboardOverviewController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const result = await getDashboardOverview(req.organization.id, req.user.id);
    res.status(200).json({
      status: "ok",
      calculatedAt: result.calculatedAt,
      overview: result.overview,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/dashboard/projects
 */
export async function getDashboardProjectsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = dashboardProjectsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "query"));
      return;
    }

    const result = await getDashboardProjects(
      req.organization.id,
      req.user.id,
      parsed.data,
    );
    res.status(200).json({
      status: "ok",
      calculatedAt: result.calculatedAt,
      projects: result.projects,
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/orgs/:orgId/dashboard/workload
 */
export async function getDashboardWorkloadController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization || !req.user) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = dashboardWorkloadQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error, "query"));
      return;
    }

    const result = await getDashboardWorkload(
      req.organization.id,
      req.user.id,
      parsed.data,
    );
    res.status(200).json({
      status: "ok",
      calculatedAt: result.calculatedAt,
      summary: result.summary,
      members: result.members,
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}
