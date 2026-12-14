ALTER TABLE "GuardianMessageOutbox" ADD COLUMN "relayMessageId" TEXT;
ALTER TABLE "GuardianMessageOutbox" ADD COLUMN "relayStatus" TEXT;
ALTER TABLE "GuardianMessageOutbox" ADD COLUMN "lastSyncedAt" DATETIME;
CREATE UNIQUE INDEX "GuardianMessageOutbox_relayMessageId_key" ON "GuardianMessageOutbox"("relayMessageId");
CREATE INDEX "GuardianMessageOutbox_relayStatus_lastSyncedAt_idx" ON "GuardianMessageOutbox"("relayStatus", "lastSyncedAt");
CREATE TABLE "SystemSyncState" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "valueJson" TEXT NOT NULL DEFAULT '{}',
  "updatedAt" DATETIME NOT NULL
);

UPDATE "LocalInstallation" SET "schemaVersion" = 6, "updatedAt" = CURRENT_TIMESTAMP;
