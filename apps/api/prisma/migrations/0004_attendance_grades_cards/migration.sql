CREATE TABLE "AttendanceRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sessionId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PRESENT',
  "source" TEXT NOT NULL,
  "exceptional" BOOLEAN NOT NULL DEFAULT false,
  "exceptionReason" TEXT,
  "idempotencyKey" TEXT,
  "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "voidedAt" DATETIME,
  "voidReason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "AttendanceRecord_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ScheduledSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AttendanceRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AttendanceRecord_sessionId_studentId_key" ON "AttendanceRecord"("sessionId", "studentId");
CREATE INDEX "AttendanceRecord_studentId_occurredAt_idx" ON "AttendanceRecord"("studentId", "occurredAt");
CREATE INDEX "AttendanceRecord_sessionId_occurredAt_idx" ON "AttendanceRecord"("sessionId", "occurredAt");

CREATE TABLE "AttendanceRequest" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "idempotencyKey" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "attendanceRecordId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "AttendanceRequest_idempotencyKey_key" ON "AttendanceRequest"("idempotencyKey");
CREATE INDEX "AttendanceRequest_sessionId_studentId_idx" ON "AttendanceRequest"("sessionId", "studentId");

CREATE TABLE "Assessment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "groupId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "assessmentType" TEXT NOT NULL DEFAULT 'EXAM',
  "maxScore" REAL NOT NULL,
  "assessmentDate" DATETIME NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "Assessment_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("maxScore" > 0)
);
CREATE INDEX "Assessment_groupId_assessmentDate_idx" ON "Assessment"("groupId", "assessmentDate");

CREATE TABLE "GradeRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "assessmentId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "score" REAL NOT NULL,
  "note" TEXT,
  "source" TEXT NOT NULL DEFAULT 'MANUAL',
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "GradeRecord_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GradeRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK ("score" >= 0)
);
CREATE UNIQUE INDEX "GradeRecord_assessmentId_studentId_key" ON "GradeRecord"("assessmentId", "studentId");
CREATE INDEX "GradeRecord_studentId_updatedAt_idx" ON "GradeRecord"("studentId", "updatedAt");

CREATE TABLE "CardCredential" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "publicCode" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "tokenValue" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "exportedAt" DATETIME,
  "firstScannedAt" DATETIME,
  "lastScannedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "CardCredential_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CardCredential_studentId_key" ON "CardCredential"("studentId");
CREATE UNIQUE INDEX "CardCredential_publicCode_key" ON "CardCredential"("publicCode");
CREATE UNIQUE INDEX "CardCredential_tokenHash_key" ON "CardCredential"("tokenHash");
CREATE INDEX "CardCredential_exportedAt_firstScannedAt_idx" ON "CardCredential"("exportedAt", "firstScannedAt");

CREATE TABLE "CardExportBatch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "batchCode" TEXT NOT NULL,
  "itemCount" INTEGER NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CardExportBatch_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CardExportBatch_batchCode_key" ON "CardExportBatch"("batchCode");
CREATE INDEX "CardExportBatch_createdAt_idx" ON "CardExportBatch"("createdAt");

CREATE TABLE "CardExportItem" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "batchId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "credentialId" TEXT NOT NULL,
  "snapshotJson" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CardExportItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "CardExportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CardExportItem_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CardExportItem_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "CardCredential"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CardExportItem_batchId_studentId_key" ON "CardExportItem"("batchId", "studentId");
CREATE INDEX "CardExportItem_studentId_createdAt_idx" ON "CardExportItem"("studentId", "createdAt");

UPDATE "LocalInstallation" SET "schemaVersion" = 4, "updatedAt" = CURRENT_TIMESTAMP;
