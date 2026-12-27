import { z } from "zod";
import { PASSWORD_POLICY } from "../utils/password";
import { uuidSchema } from "./auth.validators";

export const organizationNameSchema = z
  .string()
  .trim()
  .min(2, "Organization name must be at least 2 characters long.")
  .max(120, "Organization name must be 120 characters or fewer.");

export const organizationSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters long.")
  .max(80, "Slug must be 80 characters or fewer.")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug must contain only lowercase letters, numbers, and single hyphens.",
  );

export const createOrganizationSchema = z.strictObject({
  name: organizationNameSchema,
  slug: organizationSlugSchema.optional(),
});

export const updateOrganizationSchema = z.strictObject({
  name: organizationNameSchema,
});

// Assigning OWNER is intentionally disallowed through standard role management
export const updateMemberRoleSchema = z.strictObject({
  role: z.enum(["ADMIN", "MEMBER"]),
});

export const updateMemberStatusSchema = z.strictObject({
  status: z.enum(["ACTIVE", "SUSPENDED"]),
});

export const transferOwnershipSchema = z.strictObject({
  targetMemberId: uuidSchema,
  previousOwnerRole: z.enum(["ADMIN", "MEMBER"]).default("ADMIN"),
  currentPassword: z
    .string()
    .min(1, "Current password is required.")
    .max(PASSWORD_POLICY.maxLength, "Invalid password length."),
});

export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
export type UpdateMemberStatusInput = z.infer<typeof updateMemberStatusSchema>;
export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;
