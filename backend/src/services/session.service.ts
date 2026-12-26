import crypto from "node:crypto";
import type { Request } from "express";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { signAccessToken } from "../utils/jwt";
import { generateOpaqueToken, hashToken } from "../utils/token";
import { PUBLIC_USER_SELECT, type PublicUser } from "./auth.service";

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  sessionId: string;
  familyId: string;
  accessToken: string;
  rawRefreshToken: string;
}

export interface RotatedSession extends IssuedSession {
  user: PublicUser;
}

type RotationOutcome =
  | { ok: true; data: RotatedSession }
  | { ok: false; reason: "invalid" | "reused" | "expired" | "concurrent" | "inactive" };

function computeRefreshExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + env.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
}

export function extractRequestMeta(req: Request): RequestMeta {
  const ip = req.ip ? req.ip.slice(0, 45) : null;
  const ua = req.get("user-agent")?.slice(0, 255) ?? null;
  return { ipAddress: ip, userAgent: ua };
}

/**
 * Create a brand-new refresh session family (used on login) and issue an
 * accompanying short-lived JWT access token referencing `session.id` via `sid`.
 * Only the SHA-256 hash of the opaque refresh token is stored in PostgreSQL.
 */
export async function createRefreshSession(
  userId: string,
  meta: RequestMeta,
): Promise<IssuedSession> {
  const sessionId = crypto.randomUUID();
  const familyId = crypto.randomUUID();
  const rawRefreshToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawRefreshToken);

  await prisma.refreshSession.create({
    data: {
      id: sessionId,
      userId,
      familyId,
      tokenHash,
      expiresAt: computeRefreshExpiry(),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    },
    select: { id: true },
  });

  const accessToken = signAccessToken(userId, sessionId);
  return { sessionId, familyId, accessToken, rawRefreshToken };
}

/**
 * Atomically rotate a refresh token inside a database transaction:
 * - Rejects unknown tokens.
 * - Detects reuse of already-rotated/revoked tokens and revokes the ENTIRE family
 *   (committed before throwing so the revocation persists!).
 * - Protects against concurrent refresh races using a conditional updateMany
 *   WHERE revoked_at IS NULL AND replaced_by_id IS NULL AND expires_at > now.
 * - Rejects expired sessions and inactive users.
 */
export async function rotateRefreshSession(
  rawRefreshToken: string,
  meta: RequestMeta,
): Promise<RotatedSession> {
  if (!rawRefreshToken || rawRefreshToken.trim().length < 32) {
    throw new HttpError(401, "Invalid or expired refresh token.");
  }

  const tokenHash = hashToken(rawRefreshToken);
  const now = new Date();

  const outcome = await prisma.$transaction<RotationOutcome>(async (tx) => {
    const existing = await tx.refreshSession.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        familyId: true,
        expiresAt: true,
        revokedAt: true,
        replacedById: true,
        user: {
          select: PUBLIC_USER_SELECT,
        },
      },
    });

    if (!existing) {
      return { ok: false, reason: "invalid" };
    }

    if (!existing.user.isActive) {
      await tx.refreshSession.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      return { ok: false, reason: "inactive" };
    }

    // Reuse detection: token was already rotated or revoked -> revoke entire family
    if (existing.revokedAt !== null || existing.replacedById !== null) {
      await tx.refreshSession.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      return { ok: false, reason: "reused" };
    }

    if (existing.expiresAt <= now) {
      await tx.refreshSession.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: now },
      });
      return { ok: false, reason: "expired" };
    }

    const newSessionId = crypto.randomUUID();
    const newRawToken = generateOpaqueToken(32);
    const newTokenHash = hashToken(newRawToken);

    // Atomic conditional claim guarantees only ONE concurrent request rotates this token
    const claimed = await tx.refreshSession.updateMany({
      where: {
        id: existing.id,
        revokedAt: null,
        replacedById: null,
        expiresAt: { gt: now },
      },
      data: {
        revokedAt: now,
        replacedById: newSessionId,
      },
    });

    if (claimed.count !== 1) {
      return { ok: false, reason: "concurrent" };
    }

    await tx.refreshSession.create({
      data: {
        id: newSessionId,
        userId: existing.userId,
        familyId: existing.familyId,
        tokenHash: newTokenHash,
        expiresAt: computeRefreshExpiry(now),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      select: { id: true },
    });

    const accessToken = signAccessToken(existing.userId, newSessionId);

    return {
      ok: true,
      data: {
        sessionId: newSessionId,
        familyId: existing.familyId,
        accessToken,
        rawRefreshToken: newRawToken,
        user: existing.user,
      },
    };
  });

  if (!outcome.ok) {
    if (outcome.reason === "reused") {
      throw new HttpError(401, "Refresh token reuse detected. Session family revoked.");
    }
    throw new HttpError(401, "Invalid or expired refresh token.");
  }

  return outcome.data;
}

/**
 * Revoke the entire session family corresponding to the presented refresh token.
 * Safe no-op if the token is missing or unrecognized (prevents token probing).
 */
export async function revokeRefreshTokenFamily(rawRefreshToken: string | undefined): Promise<void> {
  if (!rawRefreshToken || rawRefreshToken.trim().length < 32) {
    return;
  }

  const tokenHash = hashToken(rawRefreshToken);
  const existing = await prisma.refreshSession.findUnique({
    where: { tokenHash },
    select: { familyId: true },
  });

  if (!existing) {
    return;
  }

  await prisma.refreshSession.updateMany({
    where: { familyId: existing.familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
