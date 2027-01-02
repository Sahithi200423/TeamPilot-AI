import { z } from "zod";
import { uuidSchema } from "./auth.validators";

export const MAX_TASKS_PAGE = 1000;
export const MAX_TASKS_LIMIT = 100;
export const MAX_TASK_DESCRIPTION_LENGTH = 5000;
export const MAX_TASK_POSITION = 2_147_483_647; // PostgreSQL INT max

export const taskStatusSchema = z.enum(["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"]);
export const taskPrioritySchema = z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]);

/**
 * Normalize UUID strings to lowercase so uppercase/lowercase representations
 * of the same UUID compare identically and never emit duplicate audit events.
 */
export const normalizedTaskUuidSchema = uuidSchema.transform((value) =>
  value.toLowerCase(),
);

export const taskTitleSchema = z
  .string()
  .trim()
  .min(2, "Task title must be at least 2 characters long.")
  .max(200, "Task title must be 200 characters or fewer.");

export const taskDescriptionSchema = z
  .string()
  .trim()
  .max(
    MAX_TASK_DESCRIPTION_LENGTH,
    `Task description must be ${MAX_TASK_DESCRIPTION_LENGTH} characters or fewer.`,
  );

export const taskPositionSchema = z
  .number()
  .int("Position must be an integer.")
  .min(0, "Position must be 0 or greater.")
  .max(MAX_TASK_POSITION, `Position must be ${MAX_TASK_POSITION} or fewer.`);

export const taskIsoDateTimeSchema = z
  .iso.datetime({ offset: true, message: "Date must be a valid ISO 8601 date-time with timezone." })
  .transform((value) => new Date(value));

export const createTaskSchema = z.strictObject({
  title: taskTitleSchema,
  description: taskDescriptionSchema.nullable().optional(),
  status: taskStatusSchema.default("TODO"),
  priority: taskPrioritySchema.default("MEDIUM"),
  assigneeId: normalizedTaskUuidSchema.nullable().optional(),
  dueDate: taskIsoDateTimeSchema.nullable().optional(),
  position: taskPositionSchema.default(0),
});

export const updateTaskSchema = z
  .strictObject({
    title: taskTitleSchema.optional(),
    description: taskDescriptionSchema.nullable().optional(),
    status: taskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    assigneeId: normalizedTaskUuidSchema.nullable().optional(),
    dueDate: taskIsoDateTimeSchema.nullable().optional(),
    position: taskPositionSchema.optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.status !== undefined ||
      data.priority !== undefined ||
      data.assigneeId !== undefined ||
      data.dueDate !== undefined ||
      data.position !== undefined,
    { message: "At least one updatable task field must be provided." },
  );

export const taskSortBySchema = z.enum(["createdAt", "dueDate", "position", "priority"]);
export const taskSortOrderSchema = z.enum(["asc", "desc"]);

export const listTasksQuerySchema = z
  .strictObject({
    page: z.coerce
      .number()
      .int("Page must be an integer.")
      .min(1, "Page must be at least 1.")
      .max(MAX_TASKS_PAGE, `Page must be ${MAX_TASKS_PAGE} or fewer.`)
      .default(1),
    limit: z.coerce
      .number()
      .int("Limit must be an integer.")
      .min(1, "Limit must be at least 1.")
      .max(MAX_TASKS_LIMIT, `Limit must be ${MAX_TASKS_LIMIT} or fewer.`)
      .default(20),
    search: z
      .string()
      .trim()
      .min(1, "Search query cannot be empty.")
      .max(100, "Search query must be 100 characters or fewer.")
      .optional(),
    status: taskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    assigneeId: z.union([normalizedTaskUuidSchema, z.literal("unassigned")]).optional(),
    dueAfter: taskIsoDateTimeSchema.optional(),
    dueBefore: taskIsoDateTimeSchema.optional(),
    sortBy: taskSortBySchema.default("createdAt"),
    sortOrder: taskSortOrderSchema.default("desc"),
    includeArchived: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
  })
  .refine(
    (query) =>
      !query.dueAfter ||
      !query.dueBefore ||
      query.dueAfter.getTime() <= query.dueBefore.getTime(),
    {
      message: "dueAfter must be earlier than or equal to dueBefore.",
      path: ["dueAfter"],
    },
  );

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
