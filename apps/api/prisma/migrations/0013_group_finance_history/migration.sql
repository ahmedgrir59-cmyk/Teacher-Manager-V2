-- Teacher Manager V2 Package 5:
-- effective-dated group default fee policy + per-student-in-group override.
-- Existing charges/payments remain immutable; new references are nullable.

CREATE TABLE "GroupBillingPolicy" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "groupId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "planSnapshotJson" TEXT NOT NULL,
  "effectiveFrom" DATETIME NOT NULL,
  "effectiveTo" DATETIME,
  "createdByUserId" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "GroupBillingPolicy_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "GroupBillingPolicy_planId_fkey" FOREIGN KEY ("planId") REFERENCES "BillingPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "GroupBillingPolicy_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE INDEX "GroupBillingPolicy_groupId_effectiveFrom_effectiveTo_idx" ON "GroupBillingPolicy"("groupId","effectiveFrom","effectiveTo");
CREATE INDEX "GroupBillingPolicy_planId_idx" ON "GroupBillingPolicy"("planId");

CREATE TABLE "GroupStudentFeeOverride" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "groupId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "effectiveFrom" DATETIME NOT NULL,
  "effectiveTo" DATETIME,
  "reason" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "GroupStudentFeeOverride_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StudyGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "GroupStudentFeeOverride_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "GroupStudentFeeOverride_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("amountMinor" >= 0),
  CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE INDEX "GroupStudentFeeOverride_groupId_studentId_effectiveFrom_effectiveTo_idx" ON "GroupStudentFeeOverride"("groupId","studentId","effectiveFrom","effectiveTo");
CREATE INDEX "GroupStudentFeeOverride_studentId_effectiveFrom_idx" ON "GroupStudentFeeOverride"("studentId","effectiveFrom");

ALTER TABLE "BillingCharge" ADD COLUMN "groupId" TEXT REFERENCES "StudyGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillingCharge" ADD COLUMN "groupBillingPolicyId" TEXT REFERENCES "GroupBillingPolicy"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillingCharge" ADD COLUMN "groupFeeOverrideId" TEXT REFERENCES "GroupStudentFeeOverride"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "BillingCharge_groupId_status_dueDate_idx" ON "BillingCharge"("groupId","status","dueDate");
CREATE INDEX "BillingCharge_groupBillingPolicyId_idx" ON "BillingCharge"("groupBillingPolicyId");
CREATE INDEX "BillingCharge_groupFeeOverrideId_idx" ON "BillingCharge"("groupFeeOverrideId");

UPDATE "LocalInstallation"
SET "schemaVersion" = 13,
    "updatedAt" = CURRENT_TIMESTAMP;
