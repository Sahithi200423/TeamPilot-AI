import { z } from "zod";

export const MAX_PROJECTS_PAGE = 1000;
export const MAX_PROJECTS_LIMIT = 100;

export const projectEditableStatusSchema = z.enum([
  "PLANNING",
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
]);

export const projectFilterStatusSchema = z.enum([
  "PLANNING",
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "ARCHIVED",
]);

export const projectNameSchema = z
  .string()
  .trim()
  .min(2, "Project name must be at least 2 characters long.")
  .max(140, "Project name must be 140 characters or fewer.");

export const projectDescriptionSchema = z
  .string()
  .trim()
  .max(2000, "Project description must be 2000 characters or fewer.");

export const createProjectSchema = z.strictObject({
  name: projectNameSchema,
  description: projectDescriptionSchema.nullable().optional(),
  status: projectEditableStatusSchema.default("PLANNING"),
});

// Setting status to ARCHIVED via PATCH is intentionally disallowed so archiving
// always flows through POST /api/orgs/:orgId/projects/:projectId/archive.
export const updateProjectSchema = z
  .strictObject({
    name: projectNameSchema.optional(),
    description: projectDescriptionSchema.nullable().optional(),
    status: projectEditableStatusSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.status !== undefined,
    { message: "At least one field (name, description, or status) must be provided." },
  );

// Parse "true"/"false" explicitly — z.coerce.boolean() treats "false" as true!
export const listProjectsQuerySchema = z.strictObject({
  page: z.coerce
    .number()
    .int("Page must be an integer.")
    .min(1, "Page must be at least 1.")
    .max(MAX_PROJECTS_PAGE, `Page must be ${MAX_PROJECTS_PAGE} or fewer.`)
    .default(1),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Limit must be at least 1.")
    .max(MAX_PROJECTS_LIMIT, `Limit must be ${MAX_PROJECTS_LIMIT} or fewer.`)
    .default(20),
  status: projectFilterStatusSchema.optional(),
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;
