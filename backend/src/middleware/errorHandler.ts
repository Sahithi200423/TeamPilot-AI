import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";

export interface ApiError extends Error {
  statusCode?: number;
}

/**
 * Handles requests that do not match any defined route.
 */
export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    status: "error",
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

/**
 * Global Express error-handling middleware.
 * Sends clean JSON responses and hides stack traces outside development.
 */
export function errorHandler(
  err: ApiError,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const statusCode =
    err.statusCode && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : 500;

  const message =
    statusCode >= 500 && env.isProduction
      ? "Internal server error"
      : err.message || "Unexpected error";

  res.status(statusCode).json({
    status: "error",
    message,
    ...(!env.isProduction && err.stack ? { stack: err.stack } : {}),
  });
}
