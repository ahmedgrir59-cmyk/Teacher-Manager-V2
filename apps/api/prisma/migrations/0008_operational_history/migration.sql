CREATE TABLE "GroupMembershipPeriod" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "groupId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "enrolledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" DATETIME,
  CONSTRAINT "GroupMembershipPeriod_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GroupMembershipPeriod_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GroupMembershipPeriod_groupId_enrolledAt_leftAt_idx" ON "GroupMembershipPeriod"("groupId", "enrolledAt", "leftAt");
CREATE INDEX "GroupMembershipPeriod_studentId_enrolledAt_leftAt_idx" ON "GroupMembershipPeriod"("studentId", "enrolledAt", "leftAt");
INSERT INTO "GroupMembershipPeriod" ("id","groupId","studentId","enrolledAt","leftAt")
SELECT lower(hex(randomblob(16))),"groupId","studentId","enrolledAt","leftAt" FROM "GroupMembership";
CREATE UNIQUE INDEX "ScheduledSession_sourceRuleId_scheduledStart_key" ON "ScheduledSession"("sourceRuleId", "scheduledStart");
