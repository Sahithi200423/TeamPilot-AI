import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { hashPassword, verifyPassword } from "../utils/password";
import { generateOpaqueToken, normalizeEmail } from "../utils/token";
import type { LoginInput, RegisterInput } from "../validators/auth.validators";

/**
 * Explicit projection guaranteeing passwordHash is NEVER returned from auth queries.
 */
export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  fullName: true,
  avatarUrl: true,
  isActive: true,
  emailVerifiedAt: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type PublicUser = Prisma.UserGetPayload<{ select: typeof PUBLIC_USER_SELECT }>;

const GENERIC_LOGIN_ERROR = "Invalid email or password.";

// Pre-computed dummy Argon2id hash generated randomly per process start.
// Used when a login email does not exist so timing matches a wrong-password check.
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword(generateOpaqueToken(24));
  }
  return dummyHashPromise;
}

/**
 * Register a new user account with normalized email and Argon2id password hash.
 */
export async function registerUser(input: RegisterInput): Promise<PublicUser> {
  const email = normalizeEmail(input.email);

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existing) {
    throw new HttpError(409, "An account with this email already exists.");
  }

  const passwordHash = await hashPassword(input.password);

  try {
    return await prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName: input.fullName,
      },
      select: PUBLIC_USER_SELECT,
    });
  } catch (err) {
    // Handle concurrent duplicate registration race safely
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "An account with this email already exists.");
    }
    throw err;
  }
}

/**
 * Authenticate a user by email and password using Argon2id verification.
 * Returns the same generic 401 error for unknown emails, wrong passwords,
 * and inactive accounts to prevent account enumeration.
 */
export async function authenticateUser(input: LoginInput): Promise<PublicUser> {
  const email = normalizeEmail(input.email);

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      ...PUBLIC_USER_SELECT,
      passwordHash: true,
    },
  });

  if (!user) {
    await verifyPassword(await getDummyHash(), input.password);
    throw new HttpError(401, GENERIC_LOGIN_ERROR);
  }

  const isPasswordValid = await verifyPassword(user.passwordHash, input.password);
  if (!isPasswordValid || !user.isActive) {
    throw new HttpError(401, GENERIC_LOGIN_ERROR);
  }

  const updatedUser = await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
    select: PUBLIC_USER_SELECT,
  });

  return updatedUser;
}
