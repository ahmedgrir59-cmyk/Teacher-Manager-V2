CREATE TABLE "CommunicationChannelSetting" (
  "channel" TEXT NOT NULL PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CHECK ("channel" IN ('WHATSAPP','SMS','EMAIL'))
);

INSERT INTO "CommunicationChannelSetting" ("channel","enabled","version","createdAt","updatedAt")
VALUES
  ('WHATSAPP',true,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
  ('SMS',true,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
  ('EMAIL',true,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);

CREATE TABLE "CommunicationAutomationRule" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "placeId" TEXT NOT NULL,
  "ruleType" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "recipientType" TEXT NOT NULL DEFAULT 'GUARDIAN',
  "titleTemplate" TEXT,
  "bodyTemplate" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CHECK ("ruleType" IN ('ABSENCE','OVERDUE','PAYMENT_CONFIRMATION')),
  CHECK ("recipientType" IN ('GUARDIAN','STUDENT'))
);
CREATE UNIQUE INDEX "CommunicationAutomationRule_placeId_ruleType_key" ON "CommunicationAutomationRule"("placeId","ruleType");
CREATE INDEX "CommunicationAutomationRule_placeId_enabled_ruleType_idx" ON "CommunicationAutomationRule"("placeId","enabled","ruleType");

CREATE TABLE "CommunicationAutomationRuleChannel" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ruleId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "priority" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "CommunicationAutomationRuleChannel_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "CommunicationAutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("channel" IN ('WHATSAPP','SMS','EMAIL')),
  CHECK ("priority" > 0)
);
CREATE UNIQUE INDEX "CommunicationAutomationRuleChannel_ruleId_channel_key" ON "CommunicationAutomationRuleChannel"("ruleId","channel");
CREATE UNIQUE INDEX "CommunicationAutomationRuleChannel_ruleId_priority_key" ON "CommunicationAutomationRuleChannel"("ruleId","priority");
CREATE INDEX "CommunicationAutomationRuleChannel_ruleId_enabled_priority_idx" ON "CommunicationAutomationRuleChannel"("ruleId","enabled","priority");

CREATE TABLE "CommunicationAutomationDispatch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "eventKey" TEXT NOT NULL,
  "ruleId" TEXT NOT NULL,
  "ruleType" TEXT NOT NULL,
  "placeId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "triggerRefId" TEXT NOT NULL,
  "triggerFingerprint" TEXT NOT NULL,
  "recipientType" TEXT NOT NULL,
  "renderedTitle" TEXT,
  "renderedBody" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL DEFAULT '{}',
  "routingJson" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  "completedAt" DATETIME,
  CONSTRAINT "CommunicationAutomationDispatch_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "CommunicationAutomationRule"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("ruleType" IN ('ABSENCE','OVERDUE','PAYMENT_CONFIRMATION')),
  CHECK ("recipientType" IN ('GUARDIAN','STUDENT')),
  CHECK ("status" IN ('ACTIVE','DELIVERED','FAILED'))
);
CREATE UNIQUE INDEX "CommunicationAutomationDispatch_eventKey_key" ON "CommunicationAutomationDispatch"("eventKey");
CREATE INDEX "CommunicationAutomationDispatch_placeId_createdAt_idx" ON "CommunicationAutomationDispatch"("placeId","createdAt");
CREATE INDEX "CommunicationAutomationDispatch_ruleId_status_createdAt_idx" ON "CommunicationAutomationDispatch"("ruleId","status","createdAt");
CREATE INDEX "CommunicationAutomationDispatch_studentId_createdAt_idx" ON "CommunicationAutomationDispatch"("studentId","createdAt");
CREATE INDEX "CommunicationAutomationDispatch_triggerRefId_idx" ON "CommunicationAutomationDispatch"("triggerRefId");

CREATE TABLE "CommunicationAutomationAttempt" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "dispatchId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "priority" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "outboxMessageId" TEXT,
  "error" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "CommunicationAutomationAttempt_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "CommunicationAutomationDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("channel" IN ('WHATSAPP','SMS','EMAIL')),
  CHECK ("priority" > 0),
  CHECK ("status" IN ('QUEUED','SENT','DELIVERED','FAILED_PERMANENT','SKIPPED'))
);
CREATE UNIQUE INDEX "CommunicationAutomationAttempt_outboxMessageId_key" ON "CommunicationAutomationAttempt"("outboxMessageId");
CREATE UNIQUE INDEX "CommunicationAutomationAttempt_dispatchId_channel_key" ON "CommunicationAutomationAttempt"("dispatchId","channel");
CREATE INDEX "CommunicationAutomationAttempt_dispatchId_priority_idx" ON "CommunicationAutomationAttempt"("dispatchId","priority");
CREATE INDEX "CommunicationAutomationAttempt_status_updatedAt_idx" ON "CommunicationAutomationAttempt"("status","updatedAt");

UPDATE "LocalInstallation"
SET "schemaVersion" = 11,
    "updatedAt" = CURRENT_TIMESTAMP;
