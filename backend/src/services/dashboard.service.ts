import { Prisma, type MemberRole, type ProjectStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import type {
  DashboardProjectsQuery,
  DashboardWorkloadQuery,
} from "../validators/dashboard.validators";

function calculateCompletionRate(completed: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.round((completed / total) * 10000) / 100;
}

/**
 * Re-verify organization status, actor membership, and optional role requirement
 * inside a `READ ONLY REPEATABLE READ` transaction snapshot so authorization
 * and aggregate metrics share one consistent database view.
 *
 * Snapshot note: If membership changes concurrently while this read transaction
 * is already executing, PostgreSQL REPEATABLE READ guarantees a consistent
 * pre-change snapshot for this response; any subsequent request observes the
 * committed revocation/demotion immediately.
 */
async function runInReadOnlySnapshot<T>(
  organizationId: string,
  actorUserId: string,
  allowedRoles: MemberRole[] | null,
  fn: (tx: Prisma.TransactionClient, calculatedAt: Date) => Promise<T>,
): Promise<T> {
  const calculatedAt = new Date();

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;

      const orgRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM organizations
        WHERE id = ${organizationId}::uuid
          AND is_active = true
          AND deleted_at IS NULL
      `;
      if (orgRows.length !== 1) {
        throw new HttpError(404, "Organization not found.");
      }

      const memberRows = await tx.$queryRaw<Array<{ role: MemberRole; status: string }>>`
        SELECT role, status
        FROM organization_members
        WHERE organization_id = ${organizationId}::uuid
          AND user_id = ${actorUserId}::uuid
      `;
      const member = memberRows[0];
      if (!member) {
        throw new HttpError(404, "Organization not found.");
      }
      if (member.status !== "ACTIVE") {
        throw new HttpError(403, "Organization membership is suspended.");
      }
      if (allowedRoles && !allowedRoles.includes(member.role)) {
        throw new HttpError(403, "Insufficient organization permissions.");
      }

      return fn(tx, calculatedAt);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

interface ProjectOverviewRow {
  total: number;
  planning: number;
  active: number;
  on_hold: number;
  completed: number;
}

interface TaskOverviewRow {
  total: number;
  todo: number;
  in_progress: number;
  in_review: number;
  done: number;
  overdue: number;
  unassigned: number;
  inactive_assigned: number;
  low: number;
  medium: number;
  high: number;
  urgent: number;
}

interface TeamOverviewRow {
  active_members: number;
  suspended_members: number;
  active_owners: number;
  active_admins: number;
  active_regular_members: number;
}

/**
 * GET /api/orgs/:orgId/dashboard/overview
 * Single consistent snapshot using 3 aggregate SQL queries (zero N+1,
 * zero raw rows loaded into memory, zero personal information returned).
 */
export async function getDashboardOverview(
  organizationId: string,
  actorUserId: string,
) {
  return runInReadOnlySnapshot(
    organizationId,
    actorUserId,
    ["OWNER", "ADMIN", "MEMBER"],
    async (tx, calculatedAt) => {
      const [projectRows, taskRows, teamRows] = await Promise.all([
        tx.$queryRaw<ProjectOverviewRow[]>`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'PLANNING')::int AS planning,
            COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
            COUNT(*) FILTER (WHERE status = 'ON_HOLD')::int AS on_hold,
            COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed
          FROM projects
          WHERE organization_id = ${organizationId}::uuid
            AND archived_at IS NULL
            AND status <> 'ARCHIVED'
        `,
        tx.$queryRaw<TaskOverviewRow[]>`
          SELECT
            COUNT(t.id)::int AS total,
            COUNT(t.id) FILTER (WHERE t.status = 'TODO')::int AS todo,
            COUNT(t.id) FILTER (WHERE t.status = 'IN_PROGRESS')::int AS in_progress,
            COUNT(t.id) FILTER (WHERE t.status = 'IN_REVIEW')::int AS in_review,
            COUNT(t.id) FILTER (WHERE t.status = 'DONE')::int AS done,
            COUNT(t.id) FILTER (
              WHERE t.due_date IS NOT NULL
                AND t.due_date < ${calculatedAt}
                AND t.status <> 'DONE'
            )::int AS overdue,
            COUNT(t.id) FILTER (WHERE t.assignee_id IS NULL)::int AS unassigned,
            COUNT(t.id) FILTER (
              WHERE t.assignee_id IS NOT NULL
                AND (om.id IS NULL OR om.status <> 'ACTIVE' OR u.id IS NULL OR u.is_active = false)
            )::int AS inactive_assigned,
            COUNT(t.id) FILTER (WHERE t.priority = 'LOW')::int AS low,
            COUNT(t.id) FILTER (WHERE t.priority = 'MEDIUM')::int AS medium,
            COUNT(t.id) FILTER (WHERE t.priority = 'HIGH')::int AS high,
            COUNT(t.id) FILTER (WHERE t.priority = 'URGENT')::int AS urgent
          FROM tasks t
          INNER JOIN projects p
            ON p.id = t.project_id
           AND p.organization_id = t.organization_id
           AND p.archived_at IS NULL
           AND p.status <> 'ARCHIVED'
          LEFT JOIN organization_members om
            ON om.organization_id = t.organization_id
           AND om.user_id = t.assignee_id
          LEFT JOIN users u
            ON u.id = t.assignee_id
          WHERE t.organization_id = ${organizationId}::uuid
            AND t.archived_at IS NULL
        `,
        tx.$queryRaw<TeamOverviewRow[]>`
          SELECT
            COUNT(*) FILTER (WHERE om.status = 'ACTIVE' AND u.is_active = true)::int AS active_members,
            COUNT(*) FILTER (WHERE om.status = 'SUSPENDED')::int AS suspended_members,
            COUNT(*) FILTER (WHERE om.status = 'ACTIVE' AND u.is_active = true AND om.role = 'OWNER')::int AS active_owners,
            COUNT(*) FILTER (WHERE om.status = 'ACTIVE' AND u.is_active = true AND om.role = 'ADMIN')::int AS active_admins,
            COUNT(*) FILTER (WHERE om.status = 'ACTIVE' AND u.is_active = true AND om.role = 'MEMBER')::int AS active_regular_members
          FROM organization_members om
          INNER JOIN users u ON u.id = om.user_id
          WHERE om.organization_id = ${organizationId}::uuid
        `,
      ]);

      const proj = projectRows[0];
      const task = taskRows[0];
      const team = teamRows[0];

      const totalTasks = Number(task?.total ?? 0);
      const doneTasks = Number(task?.done ?? 0);

      return {
        calculatedAt: calculatedAt.toISOString(),
        overview: {
          projects: {
            total: Number(proj?.total ?? 0),
            byStatus: {
              PLANNING: Number(proj?.planning ?? 0),
              ACTIVE: Number(proj?.active ?? 0),
              ON_HOLD: Number(proj?.on_hold ?? 0),
              COMPLETED: Number(proj?.completed ?? 0),
            },
          },
          tasks: {
            total: totalTasks,
            byStatus: {
              TODO: Number(task?.todo ?? 0),
              IN_PROGRESS: Number(task?.in_progress ?? 0),
              IN_REVIEW: Number(task?.in_review ?? 0),
              DONE: doneTasks,
            },
            byPriority: {
              LOW: Number(task?.low ?? 0),
              MEDIUM: Number(task?.medium ?? 0),
              HIGH: Number(task?.high ?? 0),
              URGENT: Number(task?.urgent ?? 0),
            },
            overdue: Number(task?.overdue ?? 0),
            unassigned: Number(task?.unassigned ?? 0),
            inactiveAssigned: Number(task?.inactive_assigned ?? 0),
            completionRate: calculateCompletionRate(doneTasks, totalTasks),
          },
          team: {
            activeMembers: Number(team?.active_members ?? 0),
            suspendedMembers: Number(team?.suspended_members ?? 0),
            activeByRole: {
              OWNER: Number(team?.active_owners ?? 0),
              ADMIN: Number(team?.active_admins ?? 0),
              MEMBER: Number(team?.active_regular_members ?? 0),
            },
          },
        },
      };
    },
  );
}

interface ProjectAnalyticsRow {
  project_id: string;
  name: string;
  status: ProjectStatus;
  total_tasks: number;
  todo_count: number;
  in_progress_count: number;
  in_review_count: number;
  done_count: number;
  overdue_count: number;
}

function buildProjectOrderBy(
  sortBy: DashboardProjectsQuery["sortBy"],
  sortOrder: DashboardProjectsQuery["sortOrder"],
): Prisma.Sql {
  const dir = sortOrder === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  switch (sortBy) {
    case "name":
      return Prisma.sql`ORDER BY LOWER(p.name) ${dir}, p.id ASC`;
    case "totalTasks":
      return Prisma.sql`ORDER BY COUNT(t.id) ${dir}, p.id ASC`;
    case "overdueCount":
      return Prisma.sql`ORDER BY overdue_count ${dir}, p.id ASC`;
    case "completionRate":
      return Prisma.sql`ORDER BY (CASE WHEN COUNT(t.id) = 0 THEN 0::double precision ELSE COUNT(t.id) FILTER (WHERE t.status = 'DONE')::double precision / COUNT(t.id)::double precision END) ${dir}, p.id ASC`;
    case "createdAt":
    default:
      return Prisma.sql`ORDER BY p.created_at ${dir}, p.id DESC`;
  }
}

/**
 * GET /api/orgs/:orgId/dashboard/projects
 * Single grouped aggregate query (zero N+1), includes zero-task projects,
 * excludes archived projects & archived tasks, bounded deterministic pagination.
 */
export async function getDashboardProjects(
  organizationId: string,
  actorUserId: string,
  query: DashboardProjectsQuery,
) {
  return runInReadOnlySnapshot(
    organizationId,
    actorUserId,
    ["OWNER", "ADMIN", "MEMBER"],
    async (tx, calculatedAt) => {
      const statusFilter = query.status
        ? Prisma.sql`AND p.status = ${query.status}::"ProjectStatus"`
        : Prisma.empty;
      const orderBy = buildProjectOrderBy(query.sortBy, query.sortOrder);
      const offset = (query.page - 1) * query.limit;

      const [rows, countRows] = await Promise.all([
        tx.$queryRaw<ProjectAnalyticsRow[]>`
          SELECT
            p.id AS project_id,
            p.name,
            p.status,
            COUNT(t.id)::int AS total_tasks,
            COUNT(t.id) FILTER (WHERE t.status = 'TODO')::int AS todo_count,
            COUNT(t.id) FILTER (WHERE t.status = 'IN_PROGRESS')::int AS in_progress_count,
            COUNT(t.id) FILTER (WHERE t.status = 'IN_REVIEW')::int AS in_review_count,
            COUNT(t.id) FILTER (WHERE t.status = 'DONE')::int AS done_count,
            COUNT(t.id) FILTER (
              WHERE t.due_date IS NOT NULL
                AND t.due_date < ${calculatedAt}
                AND t.status <> 'DONE'
            )::int AS overdue_count
          FROM projects p
          LEFT JOIN tasks t
            ON t.project_id = p.id
           AND t.organization_id = p.organization_id
           AND t.archived_at IS NULL
          WHERE p.organization_id = ${organizationId}::uuid
            AND p.archived_at IS NULL
            AND p.status <> 'ARCHIVED'
            ${statusFilter}
          GROUP BY p.id, p.name, p.status, p.created_at
          ${orderBy}
          LIMIT ${query.limit}
          OFFSET ${offset}
        `,
        tx.$queryRaw<Array<{ total: number }>>`
          SELECT COUNT(*)::int AS total
          FROM projects p
          WHERE p.organization_id = ${organizationId}::uuid
            AND p.archived_at IS NULL
            AND p.status <> 'ARCHIVED'
            ${statusFilter}
        `,
      ]);

      const total = Number(countRows[0]?.total ?? 0);

      return {
        calculatedAt: calculatedAt.toISOString(),
        projects: rows.map((row) => {
          const totalTasks = Number(row.total_tasks);
          const doneCount = Number(row.done_count);
          return {
            projectId: row.project_id,
            name: row.name,
            status: row.status,
            totalTasks,
            todoCount: Number(row.todo_count),
            inProgressCount: Number(row.in_progress_count),
            inReviewCount: Number(row.in_review_count),
            doneCount,
            overdueCount: Number(row.overdue_count),
            completionRate: calculateCompletionRate(doneCount, totalTasks),
          };
        }),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
        },
      };
    },
  );
}

interface WorkloadMemberRow {
  user_id: string;
  full_name: string;
  role: MemberRole;
  assigned_tasks: number;
  unfinished_tasks: number;
  completed_tasks: number;
  overdue_tasks: number;
}

interface WorkloadSummaryRow {
  unassigned_tasks: number;
  inactive_assigned_tasks: number;
}

function buildWorkloadOrderBy(
  sortBy: DashboardWorkloadQuery["sortBy"],
  sortOrder: DashboardWorkloadQuery["sortOrder"],
): Prisma.Sql {
  const dir = sortOrder === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  switch (sortBy) {
    case "assignedTasks":
      return Prisma.sql`ORDER BY assigned_tasks ${dir}, u.id ASC`;
    case "unfinishedTasks":
      return Prisma.sql`ORDER BY unfinished_tasks ${dir}, u.id ASC`;
    case "completedTasks":
      return Prisma.sql`ORDER BY completed_tasks ${dir}, u.id ASC`;
    case "overdueTasks":
      return Prisma.sql`ORDER BY overdue_tasks ${dir}, u.id ASC`;
    case "fullName":
    default:
      return Prisma.sql`ORDER BY LOWER(u.full_name) ${dir}, u.id ASC`;
  }
}

/**
 * GET /api/orgs/:orgId/dashboard/workload
 * Restricted to OWNER and ADMIN (MEMBER receives 403).
 * Returns active members (including zero-workload members) without exposing emails,
 * passwords, tokens, or former/suspended members' personal data.
 */
export async function getDashboardWorkload(
  organizationId: string,
  actorUserId: string,
  query: DashboardWorkloadQuery,
) {
  return runInReadOnlySnapshot(
    organizationId,
    actorUserId,
    ["OWNER", "ADMIN"],
    async (tx, calculatedAt) => {
      const orderBy = buildWorkloadOrderBy(query.sortBy, query.sortOrder);
      const offset = (query.page - 1) * query.limit;

      const [memberRows, countRows, summaryRows] = await Promise.all([
        tx.$queryRaw<WorkloadMemberRow[]>`
          SELECT
            u.id AS user_id,
            u.full_name,
            om.role,
            COUNT(t.id)::int AS assigned_tasks,
            COUNT(t.id) FILTER (WHERE t.status <> 'DONE')::int AS unfinished_tasks,
            COUNT(t.id) FILTER (WHERE t.status = 'DONE')::int AS completed_tasks,
            COUNT(t.id) FILTER (
              WHERE t.due_date IS NOT NULL
                AND t.due_date < ${calculatedAt}
                AND t.status <> 'DONE'
            )::int AS overdue_tasks
          FROM organization_members om
          INNER JOIN users u
            ON u.id = om.user_id
           AND u.is_active = true
          LEFT JOIN tasks t
            ON t.organization_id = om.organization_id
           AND t.assignee_id = u.id
           AND t.archived_at IS NULL
           AND EXISTS (
             SELECT 1
             FROM projects p
             WHERE p.id = t.project_id
               AND p.organization_id = t.organization_id
               AND p.archived_at IS NULL
               AND p.status <> 'ARCHIVED'
           )
          WHERE om.organization_id = ${organizationId}::uuid
            AND om.status = 'ACTIVE'
          GROUP BY u.id, u.full_name, om.role
          ${orderBy}
          LIMIT ${query.limit}
          OFFSET ${offset}
        `,
        tx.$queryRaw<Array<{ total: number }>>`
          SELECT COUNT(*)::int AS total
          FROM organization_members om
          INNER JOIN users u
            ON u.id = om.user_id
           AND u.is_active = true
          WHERE om.organization_id = ${organizationId}::uuid
            AND om.status = 'ACTIVE'
        `,
        tx.$queryRaw<WorkloadSummaryRow[]>`
          SELECT
            COUNT(t.id) FILTER (WHERE t.assignee_id IS NULL)::int AS unassigned_tasks,
            COUNT(t.id) FILTER (
              WHERE t.assignee_id IS NOT NULL
                AND (om.id IS NULL OR om.status <> 'ACTIVE' OR u.id IS NULL OR u.is_active = false)
            )::int AS inactive_assigned_tasks
          FROM tasks t
          INNER JOIN projects p
            ON p.id = t.project_id
           AND p.organization_id = t.organization_id
           AND p.archived_at IS NULL
           AND p.status <> 'ARCHIVED'
          LEFT JOIN organization_members om
            ON om.organization_id = t.organization_id
           AND om.user_id = t.assignee_id
          LEFT JOIN users u
            ON u.id = t.assignee_id
          WHERE t.organization_id = ${organizationId}::uuid
            AND t.archived_at IS NULL
        `,
      ]);

      const total = Number(countRows[0]?.total ?? 0);
      const summary = summaryRows[0];

      return {
        calculatedAt: calculatedAt.toISOString(),
        summary: {
          unassignedTasks: Number(summary?.unassigned_tasks ?? 0),
          inactiveAssignedTasks: Number(summary?.inactive_assigned_tasks ?? 0),
        },
        members: memberRows.map((row) => ({
          userId: row.user_id,
          fullName: row.full_name,
          role: row.role,
          assignedTasks: Number(row.assigned_tasks),
          unfinishedTasks: Number(row.unfinished_tasks),
          completedTasks: Number(row.completed_tasks),
          overdueTasks: Number(row.overdue_tasks),
        })),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
        },
      };
    },
  );
}
