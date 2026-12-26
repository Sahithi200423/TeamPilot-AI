import crypto from "node:crypto";

/**
 * Generate a cryptographically secure, URL-safe opaque token
 * (used for refresh tokens and organization invitation tokens).
 *
 * Default: 32 random bytes (256 bits of entropy).
 */
export function generateOpaqueToken(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 128) {
    throw new Error("Token byteLength must be an integer between 16 and 128.");
  }

  return crypto.randomBytes(byteLength).toString("base64url");
}

/**
 * Deterministically hash an opaque token using SHA-256 (hex output).
 * Only token hashes are stored in PostgreSQL (refresh_sessions.token_hash,
 * invitations.token_hash) so a database read leak never exposes usable tokens.
 */
export function hashToken(rawToken: string): string {
  if (!rawToken || rawToken.trim().length === 0) {
    throw new Error("Token cannot be empty.");
  }

  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/**
 * Constant-time comparison for equal-length hex digests (e.g., SHA-256 hashes).
 * Prevents timing side-channel leaks.
 */
export function timingSafeEqualHex(hexA: string, hexB: string): boolean {
  if (!hexA || !hexB || hexA.length !== hexB.length) {
    return false;
  }

  if (!/^[0-9a-f]+$/i.test(hexA) || !/^[0-9a-f]+$/i.test(hexB)) {
    return false;
  }

  const bufA = Buffer.from(hexA, "hex");
  const bufB = Buffer.from(hexB, "hex");

  if (bufA.length !== bufB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Normalize an email address for consistent storage and duplicate checks.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
