-- Teacher Manager V2 Stage 1: explicit group education stage and schedule policy.
-- Existing academicYear/gradeLevel data is preserved unchanged.
ALTER TABLE "StudyGroup" ADD COLUMN "educationStage" TEXT CHECK ("educationStage" IS NULL OR "educationStage" IN ('PRIMARY','PREPARATORY','SECONDARY'));
ALTER TABLE "StudyGroup" ADD COLUMN "scheduleMode" TEXT NOT NULL DEFAULT 'FLEXIBLE' CHECK ("scheduleMode" IN ('FIXED','FLEXIBLE'));

-- Preserve the intent of legacy groups that already have an active recurring timetable.
UPDATE "StudyGroup"
SET "scheduleMode" = 'FIXED'
WHERE EXISTS (
  SELECT 1 FROM "GroupScheduleRule"
  WHERE "GroupScheduleRule"."groupId" = "StudyGroup"."id"
    AND "GroupScheduleRule"."status" = 'ACTIVE'
);

UPDATE "LocalInstallation"
SET "schemaVersion" = 10,
    "updatedAt" = CURRENT_TIMESTAMP;
