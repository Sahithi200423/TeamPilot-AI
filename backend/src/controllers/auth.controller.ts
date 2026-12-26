import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import { authenticateUser, registerUser } from "../services/auth.service";
import {
  createRefreshSession,
  extractRequestMeta,
  revokeRefreshTokenFamily,
  rotateRefreshSession,
} from "../services/session.service";
import {
  REFRESH_COOKIE_NAME,
  clearRefreshTokenCookie,
  setRefreshTokenCookie,
} from "../utils/cookies";
import { HttpError } from "../utils/httpError";
import { loginSchema, registerSchema } from "../validators/auth.validators";

function formatValidationError(error: ZodError): {
  status: "error";
  message: string;
  errors: Array<{ field: string; message: string }>;
} {
  return {
    status: "error",
    message: "Validation failed.",
    errors: error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join(".") : "body",
      message: issue.message,
    })),
  };
}

/**
 * POST /api/auth/register
 */
export async function registerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const user = await registerUser(parsed.data);

    res.status(201).json({
      status: "ok",
      message: "Account registered successfully.",
      user,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/login
 * Verifies credentials, creates a hashed RefreshSession, sets HttpOnly refresh cookie,
 * and returns a short-lived HS256 JWT access token (never returns raw refresh token in body).
 */
export async function loginController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(formatValidationError(parsed.error));
      return;
    }

    const user = await authenticateUser(parsed.data);
    const session = await createRefreshSession(user.id, extractRequestMeta(req));

    setRefreshTokenCookie(res, session.rawRefreshToken);

    res.status(200).json({
      status: "ok",
      message: "Login successful.",
      user,
      accessToken: session.accessToken,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/refresh
 * Atomically rotates the HttpOnly refresh cookie and returns a new access token.
 * Clears cookie on failure (invalid/expired/reused/concurrent).
 */
export async function refreshController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawCookie: unknown = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof rawCookie !== "string" || rawCookie.trim().length === 0) {
      throw new HttpError(401, "Refresh token is required.");
    }

    const rotated = await rotateRefreshSession(rawCookie, extractRequestMeta(req));
    setRefreshTokenCookie(res, rotated.rawRefreshToken);

    res.status(200).json({
      status: "ok",
      accessToken: rotated.accessToken,
    });
  } catch (err) {
    if (err instanceof HttpError && err.statusCode === 401) {
      clearRefreshTokenCookie(res);
    }
    next(err);
  }
}

/**
 * POST /api/auth/logout
 * Revokes the current refresh session family in PostgreSQL and clears the HttpOnly cookie.
 */
export async function logoutController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawCookie: unknown = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof rawCookie === "string") {
      await revokeRefreshTokenFamily(rawCookie);
    }

    clearRefreshTokenCookie(res);

    res.status(200).json({
      status: "ok",
      message: "Logged out successfully.",
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/auth/me
 * Protected route validating JWT access token, active session (`sid`), and active user.
 */
export function meController(req: Request, res: Response): void {
  res.status(200).json({
    status: "ok",
    user: req.user,
  });
}
