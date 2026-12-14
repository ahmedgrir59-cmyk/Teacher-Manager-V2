CREATE TABLE "Student" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentCode" TEXT NOT NULL,
  "fullName" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "phone" TEXT,
  "guardianName" TEXT,
  "guardianPhone" TEXT,
  "gradeLevel" TEXT,
  "academicYear" TEXT,
  "placeId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "serviceStatus" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  "activationOrdinal" INTEGER NOT NULL,
  "archiveReason" TEXT,
  "archivedAt" DATETIME,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "Student_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Student_studentCode_key" ON "Student"("studentCode");
CREATE UNIQUE INDEX "Student_activationOrdinal_key" ON "Student"("activationOrdinal");
CREATE INDEX "Student_placeId_status_fullName_idx" ON "Student"("placeId", "status", "fullName");
CREATE INDEX "Student_normalizedName_idx" ON "Student"("normalizedName");
CREATE INDEX "Student_guardianPhone_idx" ON "Student"("guardianPhone");

CREATE TABLE "StudyGroup" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "subject" TEXT,
  "gradeLevel" TEXT,
  "academicYear" TEXT,
  "capacity" INTEGER NOT NULL DEFAULT 40,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "placeId" TEXT NOT NULL,
  "teacherUserId" TEXT,
  "archiveReason" TEXT,
  "archivedAt" DATETIME,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "StudyGroup_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StudyGroup_teacherUserId_fkey" FOREIGN KEY ("teacherUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StudyGroup_placeId_normalizedName_key" ON "StudyGroup"("placeId", "normalizedName");
CREATE INDEX "StudyGroup_placeId_status_idx" ON "StudyGroup"("placeId", "status");

CREATE TABLE "GroupMembership" (
  "groupId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "enrolledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" DATETIME,
  PRIMARY KEY ("groupId", "studentId"),
  CONSTRAINT "GroupMembership_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GroupMembership_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GroupMembership_studentId_leftAt_idx" ON "GroupMembership"("studentId", "leftAt");

CREATE TABLE "GroupScheduleRule" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "groupId" TEXT NOT NULL,
  "title" TEXT,
  "weekday" INTEGER NOT NULL,
  "localStartMinutes" INTEGER NOT NULL,
  "durationMinutes" INTEGER NOT NULL,
  "startsOn" DATETIME NOT NULL,
  "endsOn" DATETIME NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "GroupScheduleRule_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("weekday" BETWEEN 0 AND 6),
  CHECK ("localStartMinutes" BETWEEN 0 AND 1439),
  CHECK ("durationMinutes" BETWEEN 15 AND 720),
  CHECK ("endsOn" >= "startsOn")
);
CREATE INDEX "GroupScheduleRule_groupId_status_idx" ON "GroupScheduleRule"("groupId", "status");
CREATE INDEX "GroupScheduleRule_weekday_localStartMinutes_idx" ON "GroupScheduleRule"("weekday", "localStartMinutes");

CREATE TABLE "ScheduledSession" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "groupId" TEXT NOT NULL,
  "placeId" TEXT NOT NULL,
  "sourceRuleId" TEXT,
  "title" TEXT,
  "scheduledStart" DATETIME NOT NULL,
  "scheduledEnd" DATETIME NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
  "sessionType" TEXT NOT NULL DEFAULT 'REGULAR',
  "cancelReason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ScheduledSession_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ScheduledSession_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ScheduledSession_sourceRuleId_fkey" FOREIGN KEY ("sourceRuleId") REFERENCES "GroupScheduleRule"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CHECK ("scheduledEnd" > "scheduledStart")
);
CREATE INDEX "ScheduledSession_scheduledStart_scheduledEnd_idx" ON "ScheduledSession"("scheduledStart", "scheduledEnd");
CREATE INDEX "ScheduledSession_groupId_scheduledStart_idx" ON "ScheduledSession"("groupId", "scheduledStart");
CREATE INDEX "ScheduledSession_placeId_scheduledStart_idx" ON "ScheduledSession"("placeId", "scheduledStart");
