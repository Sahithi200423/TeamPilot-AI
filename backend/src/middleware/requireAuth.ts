import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";
import { PUBLIC_USER_SELECT } from "../services/auth.service";
import { HttpError } from "../utils/httpError";
import { verifyAccessToken } from "../utils/jwt";

/**
 * Authenticates private API requests via `Authorization: Bearer <accessToken>`.
 *
 * Verifies:
 * 1. HS256 JWT signature, issuer, audience, expiry, sub, sid, and type === "access".
 * 2. Referenced RefreshSession (`sid`) belongs to `sub`, is NOT revoked, and is NOT expired.
 * 3. Referenced User (`sub`) still exists and is active (`isActive === true`).
 */
export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new HttpError(401, "Authentication required.");
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const claims = verifyAccessToken(token);

    const session = await prisma.refreshSession.findFirst({
      where: {
        id: claims.sid,
        userId: claims.sub,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        user: {
          select: PUBLIC_USER_SELECT,
        },
      },
    });

    if (!session || !session.user.isActive) {
      throw new HttpError(401, "Invalid or expired session.");
    }

    req.user = session.user;
    req.sessionId = session.id;
    next();
  } catch (err) {
    next(err);
  }
}
