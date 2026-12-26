import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";
import { HttpError } from "../utils/httpError";

/**
 * CSRF protection for cookie-authenticated endpoints (refresh, logout).
 *
 * Defenses enforced:
 * 1. Blocks requests flagged by browsers as `Sec-Fetch-Site: cross-site`.
 * 2. When `Origin` (or fallback `Referer`) is present, validates it matches `CORS_ORIGIN`.
 * 3. Requires a custom header (`X-Requested-With` or `X-CSRF-Protection`), which plain
 *    cross-site HTML forms cannot attach without a CORS preflight.
 */
export function requireCsrfProtection(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite && fetchSite.toLowerCase() === "cross-site") {
    next(new HttpError(403, "Cross-site request blocked."));
    return;
  }

  const origin = req.get("origin");
  if (origin) {
    if (!env.corsOrigins.includes(origin)) {
      next(new HttpError(403, "Request origin is not allowed."));
      return;
    }
  } else {
    const referer = req.get("referer");
    if (referer) {
      try {
        const refererOrigin = new URL(referer).origin;
        if (!env.corsOrigins.includes(refererOrigin)) {
          next(new HttpError(403, "Request referer origin is not allowed."));
          return;
        }
      } catch {
        next(new HttpError(403, "Invalid request referer."));
        return;
      }
    }
  }

  const requestedWith = req.get("x-requested-with");
  const csrfHeader = req.get("x-csrf-protection");
  if (!requestedWith && !csrfHeader) {
    next(new HttpError(403, "Missing CSRF protection header."));
    return;
  }

  next();
}
