import argon2, { type HashOptions } from "argon2";

/**
 * Argon2id parameters aligned with OWASP Password Storage recommendations.
 * - memoryCost: 65536 KiB (64 MiB)
 * - timeCost: 3 iterations
 * - parallelism: 1 lane
 */
export const ARGON2_OPTIONS: HashOptions & { raw: false } = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
  raw: false,
};

export const PASSWORD_POLICY = {
  minLength: 8,
  maxLength: 128,
} as const;

/**
 * Hash a plaintext password using Argon2id with a unique random salt.
 * Never store or log plaintext passwords.
 */
export async function hashPassword(plainPassword: string): Promise<string> {
  if (!plainPassword || plainPassword.length > PASSWORD_POLICY.maxLength) {
    throw new Error("Password does not meet length requirements.");
  }

  return argon2.hash(plainPassword, ARGON2_OPTIONS);
}

/**
 * Securely verify a plaintext password against an Argon2id hash.
 * Uses constant-time verification internally and returns false on malformed hashes.
 */
export async function verifyPassword(
  storedHash: string,
  plainPassword: string,
): Promise<boolean> {
  if (!storedHash || !plainPassword || plainPassword.length > PASSWORD_POLICY.maxLength) {
    return false;
  }

  try {
    return await argon2.verify(storedHash, plainPassword);
  } catch {
    return false;
  }
}
