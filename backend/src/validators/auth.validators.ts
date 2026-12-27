import { z } from "zod";
import { PASSWORD_POLICY } from "../utils/password";
import { normalizeEmail } from "../utils/token";

export const emailSchema = z
  .string()
  .trim()
  .max(255, "Email must be 255 characters or fewer.")
  .pipe(z.email("Please provide a valid email address."))
  .transform((value) => normalizeEmail(value));

export const strongPasswordSchema = z
  .string()
  .min(
    PASSWORD_POLICY.minLength,
    `Password must be at least ${PASSWORD_POLICY.minLength} characters long.`,
  )
  .max(
    PASSWORD_POLICY.maxLength,
    `Password must be ${PASSWORD_POLICY.maxLength} characters or fewer.`,
  )
  .regex(/[a-z]/, "Password must contain at least one lowercase letter.")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter.")
  .regex(/[0-9]/, "Password must contain at least one number.")
  .regex(/[^A-Za-z0-9]/, "Password must contain at least one special character.");

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, "Full name must be at least 2 characters long.")
  .max(120, "Full name must be 120 characters or fewer.");

export const registerSchema = z.strictObject({
  email: emailSchema,
  password: strongPasswordSchema,
  fullName: fullNameSchema,
});

// Login intentionally does NOT leak password-complexity rules to reduce noise
// and avoid giving hints about password policies during credential stuffing.
export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z
    .string()
    .min(1, "Password is required.")
    .max(PASSWORD_POLICY.maxLength, "Invalid password length."),
});

export const inviteRoleSchema = z.enum(["ADMIN", "MEMBER"]);

export const createInvitationSchema = z.strictObject({
  email: emailSchema,
  role: inviteRoleSchema.default("MEMBER"),
});

export const inviteTokenSchema = z.strictObject({
  token: z
    .string()
    .trim()
    .min(32, "Invitation token is invalid.")
    .max(256, "Invitation token is invalid.")
    .regex(/^[A-Za-z0-9_-]+$/, "Invitation token format is invalid."),
});

export const uuidSchema = z.uuid("Invalid identifier format.");

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
export type InviteTokenInput = z.infer<typeof inviteTokenSchema>;
