-- Recipient expansion without rebuilding existing parent tables.
-- Existing automation rules remain single-recipient internally unless bothRecipients is enabled.

ALTER TABLE "CommunicationAutomationRule"
ADD COLUMN "bothRecipients" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ReportSchedule"
ADD COLUMN "recipientType" TEXT NOT NULL DEFAULT 'GUARDIAN'
CHECK ("recipientType" IN ('GUARDIAN','STUDENT','BOTH'));

ALTER TABLE "ReportScheduleDelivery"
ADD COLUMN "recipientType" TEXT NOT NULL DEFAULT 'GUARDIAN'
CHECK ("recipientType" IN ('GUARDIAN','STUDENT'));

DROP INDEX "ReportScheduleDelivery_runId_studentId_key";
CREATE UNIQUE INDEX "ReportScheduleDelivery_runId_studentId_recipientType_key"
ON "ReportScheduleDelivery"("runId","studentId","recipientType");

UPDATE "LocalInstallation"
SET "schemaVersion" = 16,
    "updatedAt" = CURRENT_TIMESTAMP;
