-- Teacher Manager V2 foundation migration. Operational domain entities begin in later phases.
CREATE TABLE "LocalInstallation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "installationId" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "LocalInstallation_installationId_key" ON "LocalInstallation"("installationId");

CREATE TABLE "FoundationAuditEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventType" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "FoundationAuditEvent_eventType_createdAt_idx" ON "FoundationAuditEvent"("eventType", "createdAt");
