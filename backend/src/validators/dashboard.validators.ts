import { z } from "zod";

export const MAX_DASHBOARD_PAGE = 1000;
export const MAX_DASHBOARD_LIMIT = 100;

/**
 * Eligible non-archived project statuses (ARCHIVED is rejected on analytics
 * filters because archived projects are excluded from Stage 12 analytics).
 */
export const activeProjectStatusSchema = z.enum([
  "PLANNING",
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
]);

export const dashboardSortOrderSchema = z.enum(["asc", "desc"]);

export const dashboardProjectsSortBySchema = z.enum([
  "createdAt",
  "name",
  "completionRate",
  "overdueCount",
  "totalTasks",
]);

export const dashboardWorkloadSortBySchema = z.enum([
  "fullName",
  "assignedTasks",
  "unfinishedTasks",
  "completedTasks",
  "overdueTasks",
]);

export const dashboardProjectsQuerySchema = z.strictObject({
  page: z.coerce
    .number()
    .int("Page must be an integer.")
    .min(1, "Page must be at least 1.")
    .max(MAX_DASHBOARD_PAGE, `Page must be ${MAX_DASHBOARD_PAGE} or fewer.`)
    .default(1),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Limit must be at least 1.")
    .max(MAX_DASHBOARD_LIMIT, `Limit must be ${MAX_DASHBOARD_LIMIT} or fewer.`)
    .default(20),
  status: activeProjectStatusSchema.optional(),
  sortBy: dashboardProjectsSortBySchema.default("createdAt"),
  sortOrder: dashboardSortOrderSchema.default("desc"),
});

export const dashboardWorkloadQuerySchema = z.strictObject({
  page: z.coerce
    .number()
    .int("Page must be an integer.")
    .min(1, "Page must be at least 1.")
    .max(MAX_DASHBOARD_PAGE, `Page must be ${MAX_DASHBOARD_PAGE} or fewer.`)
    .default(1),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Limit must be at least 1.")
    .max(MAX_DASHBOARD_LIMIT, `Limit must be ${MAX_DASHBOARD_LIMIT} or fewer.`)
    .default(20),
  sortBy: dashboardWorkloadSortBySchema.default("fullName"),
  sortOrder: dashboardSortOrderSchema.default("asc"),
});

export type DashboardProjectsQuery = z.infer<typeof dashboardProjectsQuerySchema>;
export type DashboardWorkloadQuery = z.infer<typeof dashboardWorkloadQuerySchema>;
