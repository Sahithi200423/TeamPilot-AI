import { z } from "zod";
import { uuidSchema } from "./auth.validators";

export const MAX_ACTIVITY_LOG_PAGE = 1000;
export const MAX_ACTIVITY_LOG_LIMIT = 100;

export const activityEntityTypeSchema = z.enum([
  "ORGANIZATION",
  "MEMBER",
  "INVITATION",
  "PROJECT",
  "TASK",
  "COMMENT",
]);

export const listActivityLogsQuerySchema = z.strictObject({
  page: z.coerce
    .number()
    .int("Page must be an integer.")
    .min(1, "Page must be at least 1.")
    .max(MAX_ACTIVITY_LOG_PAGE, `Page must be ${MAX_ACTIVITY_LOG_PAGE} or fewer.`)
    .default(1),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Limit must be at least 1.")
    .max(MAX_ACTIVITY_LOG_LIMIT, `Limit must be ${MAX_ACTIVITY_LOG_LIMIT} or fewer.`)
    .default(20),
  entityType: activityEntityTypeSchema.optional(),
  entityId: uuidSchema.optional(),
  action: z
    .string()
    .trim()
    .min(1, "Action filter cannot be empty.")
    .max(80, "Action filter must be 80 characters or fewer.")
    .regex(/^[A-Z0-9_]+$/, "Action filter must contain only uppercase letters, digits, and underscores.")
    .optional(),
  actorId: uuidSchema.optional(),
});

export type ListActivityLogsQuery = z.infer<typeof listActivityLogsQuerySchema>;
