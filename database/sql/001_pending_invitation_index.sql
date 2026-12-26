-- Supplementary PostgreSQL index (Prisma schema does not natively express
-- partial unique indexes with lower()).
--
-- Purpose: Prevent duplicate PENDING invitations for the same email inside
-- the same organization, while allowing re-inviting after EXPIRED / REVOKED.
--
-- Apply after running the initial Prisma migration.

CREATE UNIQUE INDEX IF NOT EXISTS invitations_org_lower_email_pending_uidx
  ON invitations (organization_id, lower(email))
  WHERE status = 'PENDING';
