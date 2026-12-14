CREATE TABLE "ReportSchedule" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "placeId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "recurrence" TEXT NOT NULL,
  "localTimeMinutes" INTEGER NOT NULL,
  "weekday" INTEGER,
  "dayOfMonth" INTEGER,
  "lookbackDays" INTEGER NOT NULL DEFAULT 7,
  "audienceType" TEXT NOT NULL DEFAULT 'ALL_ACTIVE_STUDENTS',
  "createdByUserId" TEXT NOT NULL,
  "nextRunAt" DATETIME NOT NULL,
  "lastRunAt" DATETIME,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CHECK ("recurrence" IN ('DAILY','WEEKLY','MONTHLY')),
  CHECK ("localTimeMinutes" >= 0 AND "localTimeMinutes" < 1440),
  CHECK ("weekday" IS NULL OR ("weekday" >= 0 AND "weekday" <= 6)),
  CHECK ("dayOfMonth" IS NULL OR ("dayOfMonth" >= 1 AND "dayOfMonth" <= 28)),
  CHECK ("lookbackDays" >= 1 AND "lookbackDays" <= 365),
  CHECK ("audienceType" IN ('ALL_ACTIVE_STUDENTS','SELECTED_STUDENTS'))
);
CREATE INDEX "ReportSchedule_placeId_enabled_nextRunAt_idx" ON "ReportSchedule"("placeId","enabled","nextRunAt");
CREATE INDEX "ReportSchedule_placeId_createdAt_idx" ON "ReportSchedule"("placeId","createdAt");

CREATE TABLE "ReportScheduleStudent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "scheduleId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReportScheduleStudent_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReportSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ReportScheduleStudent_scheduleId_studentId_key" ON "ReportScheduleStudent"("scheduleId","studentId");
CREATE INDEX "ReportScheduleStudent_scheduleId_idx" ON "ReportScheduleStudent"("scheduleId");

CREATE TABLE "ReportScheduleChannel" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "scheduleId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "priority" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ReportScheduleChannel_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReportSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("channel" IN ('WHATSAPP','SMS','EMAIL')),
  CHECK ("priority" > 0)
);
CREATE UNIQUE INDEX "ReportScheduleChannel_scheduleId_channel_key" ON "ReportScheduleChannel"("scheduleId","channel");
CREATE UNIQUE INDEX "ReportScheduleChannel_scheduleId_priority_key" ON "ReportScheduleChannel"("scheduleId","priority");
CREATE INDEX "ReportScheduleChannel_scheduleId_enabled_priority_idx" ON "ReportScheduleChannel"("scheduleId","enabled","priority");

CREATE TABLE "ReportScheduleRun" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "runKey" TEXT NOT NULL,
  "scheduleId" TEXT NOT NULL,
  "placeId" TEXT NOT NULL,
  "runType" TEXT NOT NULL,
  "dueAt" DATETIME NOT NULL,
  "periodFrom" TEXT NOT NULL,
  "periodTo" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ReportScheduleRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReportSchedule"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("runType" IN ('SCHEDULED','MANUAL')),
  CHECK ("status" IN ('ACTIVE','DELIVERED','PARTIAL','FAILED','EMPTY'))
);
CREATE UNIQUE INDEX "ReportScheduleRun_runKey_key" ON "ReportScheduleRun"("runKey");
CREATE INDEX "ReportScheduleRun_scheduleId_createdAt_idx" ON "ReportScheduleRun"("scheduleId","createdAt");
CREATE INDEX "ReportScheduleRun_placeId_createdAt_idx" ON "ReportScheduleRun"("placeId","createdAt");
CREATE INDEX "ReportScheduleRun_status_updatedAt_idx" ON "ReportScheduleRun"("status","updatedAt");

CREATE TABLE "ReportScheduleDelivery" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "runId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "routingJson" TEXT NOT NULL,
  "renderedTitle" TEXT,
  "renderedBody" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  "completedAt" DATETIME,
  CONSTRAINT "ReportScheduleDelivery_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ReportScheduleRun"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("status" IN ('ACTIVE','DELIVERED','FAILED'))
);
CREATE UNIQUE INDEX "ReportScheduleDelivery_runId_studentId_key" ON "ReportScheduleDelivery"("runId","studentId");
CREATE INDEX "ReportScheduleDelivery_runId_status_idx" ON "ReportScheduleDelivery"("runId","status");
CREATE INDEX "ReportScheduleDelivery_studentId_createdAt_idx" ON "ReportScheduleDelivery"("studentId","createdAt");

CREATE TABLE "ReportScheduleAttempt" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "deliveryId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "priority" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "outboxMessageId" TEXT,
  "error" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ReportScheduleAttempt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "ReportScheduleDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("channel" IN ('WHATSAPP','SMS','EMAIL')),
  CHECK ("priority" > 0),
  CHECK ("status" IN ('QUEUED','SENT','DELIVERED','FAILED_PERMANENT','SKIPPED'))
);
CREATE UNIQUE INDEX "ReportScheduleAttempt_outboxMessageId_key" ON "ReportScheduleAttempt"("outboxMessageId");
CREATE UNIQUE INDEX "ReportScheduleAttempt_deliveryId_channel_key" ON "ReportScheduleAttempt"("deliveryId","channel");
CREATE INDEX "ReportScheduleAttempt_deliveryId_priority_idx" ON "ReportScheduleAttempt"("deliveryId","priority");
CREATE INDEX "ReportScheduleAttempt_status_updatedAt_idx" ON "ReportScheduleAttempt"("status","updatedAt");

UPDATE "LocalInstallation"
SET "schemaVersion" = 12,
    "updatedAt" = CURRENT_TIMESTAMP;
