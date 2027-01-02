# TeamPilot AI — Security & Hardening Notes

Targeted documentation of known risks, privacy limitations, and future hardening items identified during Stage 10F/10H reviews.

## 1. Audit Log Title Privacy Limitation (`L-05`)
- `TASK_CREATED`, `TASK_UPDATED`, and `TASK_ARCHIVED` intentionally record `title` (and `previousTitle` / `newTitle`) in `activity_logs.metadata` for human-readable audit trails.
- Task `description` text, passwords, password hashes, raw tokens, token hashes, secrets, cookies, authorization headers, IP addresses, and user-agent strings are **never** exposed in audit metadata or ordinary API responses.
- **User guidance:** Do not enter secrets, credentials, or sensitive personal data into task titles, because audit logs are append-only historical records.

## 2. Prisma CLI Dependency Advisories (`D-01`)
`npm --prefix backend audit` (and `--omit=dev`) reports 4 high-severity advisories originating from `prisma@6.19.3`:

| Package | Installed | Advisory | CWE / Affected | Dependency Path |
| --- | --- | --- | --- | --- |
| `deepmerge-ts` | `7.1.5` | `GHSA-ggr8-5vv4-36mx` | `CWE-674` / `<8.0.0` | `prisma@6.19.3` → `@prisma/config@6.19.3` → `deepmerge-ts` |
| `effect` | `3.21.0` | `GHSA-7589-6fvf-x4pw` | `CWE-1333` / `<=3.22.0` | `prisma@6.19.3` → `@prisma/config@6.19.3` → `effect` |
| `@prisma/config` | `6.19.3` | Transitive meta-entry | `>=6.13.0-dev.1` | `prisma@6.19.3` → `@prisma/config` |
| `prisma` | `6.19.3` | Transitive meta-entry | `6.13.0-dev.1 - 7.10.0` | `devDependencies` (deduped under `@prisma/client`) |

- **Runtime impact:** None of `prisma`, `@prisma/config`, `deepmerge-ts`, or `effect` are imported by the compiled runtime Express server (`backend/dist/server.js`).
- **Remediation:** Do **not** run `npm audit fix --force`. Evaluate a breaking major upgrade to Prisma 8 in a dedicated maintenance PR.

## 3. Canonical Lock Ordering (`L-02`)
Stage 10 task mutations acquire PostgreSQL row locks in this fixed order:
1. `organizations` (`FOR SHARE`)
2. `organization_members` (`FOR SHARE` — actor revalidation)
3. `projects` (`FOR SHARE`)
4. `tasks` (`FOR UPDATE` — update/archive only)
5. `users` (`FOR SHARE`) → `organization_members` (`FOR SHARE` — assignee validation only)

Any future endpoint (especially **user deactivation**) must avoid inverting this order (e.g., do not lock `users FOR UPDATE` and then lock `organizations`/`projects`/`tasks`).

## 4. Test Database Isolation
All Stage 3–10 database-mutating integration tests use the shared fail-closed guard (`backend/tests/helpers/testDbGuard.ts`), which verifies `current_database() === "teampil_ot_ai_test"`, local loopback server address (`127.0.0.1/32` or `::1/128`), and port `5432` before starting HTTP servers or creating fixtures.

## 5. Additional Non-Blocking Hardening Backlog
- **Stage 9 `project.service.ts` (`L-03`):** Add `organizations (FOR SHARE)` lock and in-transaction actor membership revalidation to `updateOrganizationProject` and `archiveOrganizationProject`, and lock the project row `FOR UPDATE` before reading `previousStatus` during archive.
- **Assignee FK (`L-06`):** `tasks.assignee_id` references `users(id) ON DELETE SET NULL`; active organization membership is enforced transactionally in application code.
- **Timeouts (`L-11`):** Configure explicit per-transaction `lock_timeout` / `statement_timeout` before high-concurrency production traffic.
- **Controller helper (`L-08`):** Deduplicate `formatValidationError` into a shared utility; decide whether trimmed empty task `description` should coerce to `null`.
