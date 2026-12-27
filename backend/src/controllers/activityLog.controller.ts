import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import { listOrganizationActivityLogs } from "../services/activityLog.service";
import { HttpError } from "../utils/httpError";
import { listActivityLogsQuerySchema } from "../validators/activityLog.validators";

function formatValidationError(error: ZodError) {
  return {
    status: "error" as const,
    message: "Validation failed.",
    errors: error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join(".") : "query",
      message: issue.message,
    })),
  };
}

/**
 * GET /api/orgs/:orgId/activity-logs
 */
export async function listActivityLogsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.organization) {
      throw new HttpError(403, "Organization membership required.");
    }

    const parsed = listActivityLogsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const result = await listOrganizationActivityLogs(req.organization.id, parsed.data);
    res.status(200).json({
      status: "ok",
      logs: result.logs,
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}
