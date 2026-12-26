# TeamPilot AI — Phase 2: Database Architecture

> **Status:** Approved architecture reference for Phase 2 implementation.  
> **Branch:** `phase-2-database` (based on `d993913 Initial TeamPilot AI foundation`)

---

## 1. Current Project Check

Before designing the database, `backend/` and `database/` were inspected:
- **`backend/package.json`** started with `express`, `cors`, and `dotenv` (plus TypeScript dev tools).
- **`backend/src/config/env.ts`** reads `NODE_ENV`, `PORT`, and `CORS_ORIGIN` (and will accept `DATABASE_URL` via `.env`, never hardcoded).
- **`backend/src/app.ts`** mounts `/` and `/api/health`, plus 404 and global error handlers.
- **`database/`** holds architecture notes, optional PostgreSQL Row-Level Security (RLS) / index SQL scripts, and future seed documentation.

> **File layout:** Prisma lives inside `backend/prisma/schema.prisma` (so the Node.js API owns the Prisma Client and migrations cleanly), and `database/` holds documentation and supplementary PostgreSQL SQL scripts.

---

## 2. Key Terms (Simple English)

| Term | Plain-English Meaning |
| --- | --- |
| **Multi-tenant** | Many companies/teams ("organizations") share one app, but each team can only ever see its own data. |
| **UUID** | A long, random, hard-to-guess ID like `550e8400-e29b-41d4-a716-446655440000`. Safer than `1, 2, 3` because outsiders cannot easily guess how many users or projects exist. |
| **Foreign Key (FK)** | A database rule ensuring a link points to a real row (for example, a Task must point to a real Project). |
| **Join Table** | A helper table that connects two tables when both sides can have many links (`User` ↔ `OrganizationMember` ↔ `Organization`). |
| **Index** | Like a book's index—it helps PostgreSQL find rows fast without scanning the whole table. |
| **Unique Constraint** | A rule preventing duplicates (for example, no two users can have the same email). |
| **Enum** | A fixed list of allowed text values (for example, Role can only be `OWNER`, `ADMIN`, or `MEMBER`). |
| **RBAC** | Role-Based Access Control—deciding what a user can do based on their role in that specific organization. |
| **Soft Delete / Archive** | Marking a row with `deletedAt` or `archivedAt` instead of erasing it right away, so accidental deletes can be recovered and audit history stays intact. |
| **Row-Level Security (RLS)** | A PostgreSQL safety feature that automatically hides rows belonging to other organizations, even if a backend query forgets a `WHERE` filter. |

---

## 3. Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    User ||--o{ OrganizationMember : "joins"
    Organization ||--o{ OrganizationMember : "has"
    Organization ||--o{ Invitation : "sends"
    User ||--o{ Invitation : "invites"
    User ||--o{ Invitation : "accepts"
    Organization ||--o{ Project : "owns"
    User ||--o{ Project : "creates"
    Organization ||--o{ Task : "owns"
    Project ||--o{ Task : "contains"
    User ||--o{ Task : "creates"
    User ||--o{ Task : "assigned to"
    Organization ||--o{ TaskComment : "owns"
    Task ||--o{ TaskComment : "has"
    User ||--o{ TaskComment : "writes"
    Organization ||--o{ ActivityLog : "records"
    User ||--o{ ActivityLog : "performs"

    User {
        uuid id PK
        string email UK
        string passwordHash
        string fullName
        boolean isActive
        timestamptz emailVerifiedAt
        timestamptz createdAt
        timestamptz updatedAt
    }
    Organization {
        uuid id PK
        string name
        string slug UK
        boolean isActive
        timestamptz deletedAt
        timestamptz createdAt
        timestamptz updatedAt
    }
    OrganizationMember {
        uuid id PK
        uuid organizationId FK
        uuid userId FK
        enum role
        enum status
        uuid invitedById FK
        timestamptz joinedAt
        timestamptz createdAt
        timestamptz updatedAt
    }
    Invitation {
        uuid id PK
        uuid organizationId FK
        string email
        enum role
        string tokenHash UK
        enum status
        uuid invitedById FK
        uuid acceptedById FK
        timestamptz expiresAt
        timestamptz createdAt
        timestamptz updatedAt
    }
    Project {
        uuid id PK
        uuid organizationId FK
        string name
        string description
        enum status
        uuid createdById FK
        timestamptz archivedAt
        timestamptz createdAt
        timestamptz updatedAt
    }
    Task {
        uuid id PK
        uuid organizationId FK
        uuid projectId FK
        string title
        string description
        enum status
        enum priority
        uuid assigneeId FK
        uuid createdById FK
        timestamptz dueDate
        int position
        timestamptz createdAt
        timestamptz updatedAt
    }
    TaskComment {
        uuid id PK
        uuid organizationId FK
        uuid taskId FK
        uuid authorId FK
        string body
        timestamptz editedAt
        timestamptz deletedAt
        timestamptz createdAt
        timestamptz updatedAt
    }
    ActivityLog {
        uuid id PK
        uuid organizationId FK
        uuid actorId FK
        enum actorType
        string action
        enum entityType
        uuid entityId
        jsonb metadata
        timestamptz createdAt
        timestamptz updatedAt
    }
```

> **Naming convention:** In Prisma models we use `camelCase` (`organizationId`, `createdAt`). Using `@map("organization_id")` and `@@map("organization_members")` maps them to standard PostgreSQL `snake_case` table/column names—clean for both TypeScript and future Python/FastAPI SQL.

---

## 4. Detailed Table Design (All 8 Required Entities)

Every table uses:
- **`id UUID PRIMARY KEY`** (`@default(uuid())` / `@db.Uuid`)
- **`createdAt TIMESTAMPTZ NOT NULL DEFAULT now()`**
- **`updatedAt TIMESTAMPTZ NOT NULL`** (UTC timestamps with timezone)

### 4.1 `User` (`users`)
Global user account. Users can belong to **multiple** organizations with different roles.

### 4.2 `Organization` (`organizations`)
Represents one tenant (company/team/workspace). Uses unique URL-safe `slug` and soft-delete `deletedAt`.

### 4.3 `OrganizationMember` (`organization_members`)
Join table connecting `User` and `Organization` with `role` (`OWNER | ADMIN | MEMBER`) and `status` (`ACTIVE | SUSPENDED`). Unique on `(organizationId, userId)`. App transactions must guarantee at least one `ACTIVE` `OWNER` per organization.

### 4.4 `Invitation` (`invitations`)
Tracks email invites using a SHA-256 `tokenHash` (never stores raw invite tokens), `status` (`PENDING | ACCEPTED | REVOKED | EXPIRED`), and `expiresAt`. See `database/sql/001_pending_invitation_index.sql` for the PostgreSQL partial unique index preventing duplicate pending invites per `(organization_id, lower(email))`.

### 4.5 `Project` (`projects`)
Tenant-scoped project with `UNIQUE (id, organizationId)` so `Task` can enforce a composite foreign key preventing cross-organization references.

### 4.6 `Task` (`tasks`)
Tenant-scoped task with composite FK `(projectId, organizationId) → projects(id, organizationId)` and `UNIQUE (id, organizationId)` for `TaskComment`.

### 4.7 `TaskComment` (`task_comments`)
Tenant-scoped comment with composite FK `(taskId, organizationId) → tasks(id, organizationId)`, soft delete (`deletedAt`), and edit timestamp (`editedAt`).

### 4.8 `ActivityLog` (`activity_logs`)
Append-only audit trail with `actorType` (`USER | SYSTEM | AI | AUTOMATION`), `entityType`, `entityId`, `metadata` (`JSONB` — never store passwords, tokens, or secrets!), `ipAddress`, and `userAgent`.

---

## 5. Relationships & Delete Behavior

- `Organization` → child records: **`RESTRICT`** (soft delete via `deletedAt`).
- `Project` → `Task`: **`RESTRICT`** (archive projects instead).
- `Task` → `TaskComment`: **`CASCADE`** (only on hard delete).
- `User` → `createdBy` / `author`: **`RESTRICT`** (deactivate user via `isActive = false`).
- `User` → `Task.assignee` / `ActivityLog.actor` / `OrganizationMember.invitedBy` / `Invitation.acceptedBy`: **`SET NULL`**.

---

## 6. Tenant Isolation Strategy (Defense in Depth)

```text
Incoming HTTP Request
  1. Auth Middleware        → Verify JWT / session → attach req.user (id, email)
  2. Tenant/RBAC Middleware → Verify active OrganizationMember(req.user.id, orgId) → attach req.org & req.role
  3. Scoped Data Queries    → EVERY Prisma query filters by { organizationId: req.org.id }
  4. PostgreSQL Safety Net  → Composite FKs + (future) Row-Level Security (RLS)
```

---

## 7. Security Risks & Mitigations

- **IDOR / Cross-Tenant Leak:** Membership verification + `organizationId` scoping + `404` on mismatch + composite FKs + future RLS.
- **Privilege Escalation / Mass Assignment:** Zod allow-lists + RBAC middleware + explicit field mapping.
- **Last-Owner Lockout:** Enforced inside a DB transaction.
- **Stolen Invite Tokens:** Store only `tokenHash`, require expiration and single-use acceptance.
- **Cross-Tenant Assignee:** Verify active `OrganizationMember(organizationId, assigneeId)` before assigning.
- **Sensitive Data Leaks:** Exclude `passwordHash` and `tokenHash` via Prisma `select`; never log secrets in `ActivityLog.metadata`.
- **Cross-Tenant RAG Leaks (Future):** Require `organizationId` on all future vector/document tables and enforce filtering in FastAPI.

---

## 8. Implementation Sequence

1. **Step 2A — Database & Prisma Setup** *(current)*
2. **Step 2B — Authentication Foundation** (`RefreshSession`, password hashing, Zod, auth routes & middleware)
3. **Step 2C — Organizations, Membership & RBAC**
4. **Step 2D — Projects, Tasks & TaskComments CRUD**
5. **Step 2E — Invitations & ActivityLog Viewer**
6. **Step 2F — Automated Multi-Tenant Isolation & Security Tests**
