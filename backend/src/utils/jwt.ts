import jwt, { type JwtPayload, type SignOptions } from "jsonwebtoken";
import { env, getJwtAccessSecret } from "../config/env";
import { uuidSchema } from "../validators/auth.validators";
import { HttpError } from "./httpError";

const JWT_ISSUER = "teampilot-ai-api";
const JWT_AUDIENCE = "teampilot-ai-client";

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  type: "access";
}

/**
 * Sign a short-lived HS256 JWT access token with minimal claims (sub, sid, type).
 */
export function signAccessToken(
  userId: string,
  sessionId: string,
  expiresInOverride?: SignOptions["expiresIn"],
): string {
  const payload: AccessTokenClaims = {
    sub: userId,
    sid: sessionId,
    type: "access",
  };

  return jwt.sign(payload, getJwtAccessSecret(), {
    algorithm: "HS256",
    expiresIn: (expiresInOverride ?? env.jwtAccessExpiresIn) as SignOptions["expiresIn"],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

/**
 * Verify a JWT access token signature, algorithm, expiry, issuer, audience,
 * and claim structure (sub, sid, type === "access").
 */
export function verifyAccessToken(token: string): AccessTokenClaims {
  if (!token || token.trim().length === 0) {
    throw new HttpError(401, "Invalid or expired access token.");
  }

  let decoded: string | JwtPayload;
  try {
    decoded = jwt.verify(token, getJwtAccessSecret(), {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  } catch {
    throw new HttpError(401, "Invalid or expired access token.");
  }

  if (typeof decoded === "string") {
    throw new HttpError(401, "Invalid or expired access token.");
  }

  const subCheck = uuidSchema.safeParse(decoded.sub);
  const sidCheck = uuidSchema.safeParse(decoded.sid);

  if (!subCheck.success || !sidCheck.success || decoded.type !== "access") {
    throw new HttpError(401, "Invalid or expired access token.");
  }

  return {
    sub: subCheck.data,
    sid: sidCheck.data,
    type: "access",
  };
}
