import type { Server } from "node:http";
import type { PrismaClient } from "@prisma/client";

const APPROVED_TEST_DB = "teampil_ot_ai_test";
const APPROVED_LOCAL_ADDRS = new Set(["127.0.0.1/32", "::1/128", "127.0.0.1", "::1"]);
const APPROVED_LOCAL_PORT = 5432;

interface DatabaseIdentityRow {
  db: string | null;
  addr: string | null;
  port: number | null;
}

/**
 * Shared fail-closed safety guard for all database-mutating integration tests.
 * Verifies the actual connected database name, loopback server address, and port
 * BEFORE starting servers or creating any test fixtures.
 * Never logs connection strings or credentials.
 */
export async function assertIsolatedTestDatabase(prisma: PrismaClient): Promise<void> {
  const rows = await prisma.$queryRaw<DatabaseIdentityRow[]>`
    SELECT current_database() AS db,
           inet_server_addr()::text AS addr,
           inet_server_port() AS port
  `;

  const row = rows[0];
  if (!row || row.db !== APPROVED_TEST_DB) {
    throw new Error(
      `FAIL-CLOSED: Refusing to run mutation tests against database "${row?.db ?? "unknown"}" (expected "${APPROVED_TEST_DB}").`,
    );
  }

  if (!row.addr || !APPROVED_LOCAL_ADDRS.has(row.addr)) {
    throw new Error(
      `FAIL-CLOSED: Refusing to run mutation tests against non-local server address "${row.addr ?? "unknown"}".`,
    );
  }

  if (row.port !== APPROVED_LOCAL_PORT) {
    throw new Error(
      `FAIL-CLOSED: Refusing to run mutation tests against unexpected PostgreSQL port "${row.port ?? "unknown"}" (expected ${APPROVED_LOCAL_PORT}).`,
    );
  }
}

/**
 * Safely cleans up Prisma client and optional HTTP server even when test
 * initialization fails before `server` finishes binding or listening.
 */
export async function closeTestResources(
  prisma: PrismaClient,
  server?: Server,
): Promise<void> {
  await prisma.$disconnect();
  if (server && server.listening) {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}
