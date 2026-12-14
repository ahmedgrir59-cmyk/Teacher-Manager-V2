-- Global external communication master switch.
-- Pausing preserves queued messages, automation rules, channel settings, report schedules, and history.

CREATE TABLE "CommunicationMasterSetting" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);

INSERT INTO "CommunicationMasterSetting" ("id","enabled","version","createdAt","updatedAt")
VALUES ('MAIN',true,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);

UPDATE "LocalInstallation"
SET "schemaVersion" = 15,
    "updatedAt" = CURRENT_TIMESTAMP;
