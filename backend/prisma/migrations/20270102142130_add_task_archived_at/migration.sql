-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "archived_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "tasks_organization_id_project_id_archived_at_created_at_idx" ON "tasks"("organization_id", "project_id", "archived_at", "created_at" DESC);
