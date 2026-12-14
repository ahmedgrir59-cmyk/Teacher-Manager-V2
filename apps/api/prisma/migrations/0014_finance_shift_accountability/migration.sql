-- Package 5 Batch A: finance accountability, immutable fee actions, and shift cash settlement.
-- 0013 is still unapplied to the real app DB (real baseline remains schemaVersion 12).
-- This migration extends the fresh 0013 group-finance history with shift/accountability fields.

ALTER TABLE "GroupStudentFeeOverride" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'SPECIAL_PRICE';
ALTER TABLE "GroupStudentFeeOverride" ADD COLUMN "createdShiftId" TEXT;
ALTER TABLE "GroupStudentFeeOverride" ADD COLUMN "endedReason" TEXT;
ALTER TABLE "GroupStudentFeeOverride" ADD COLUMN "endedByUserId" TEXT;
ALTER TABLE "GroupStudentFeeOverride" ADD COLUMN "endedShiftId" TEXT;

ALTER TABLE "Payment" ADD COLUMN "reversalShiftId" TEXT;

ALTER TABLE "WorkShift" ADD COLUMN "expectedCashMinor" INTEGER;
ALTER TABLE "WorkShift" ADD COLUMN "countedCashMinor" INTEGER;
ALTER TABLE "WorkShift" ADD COLUMN "cashDifferenceMinor" INTEGER;
ALTER TABLE "WorkShift" ADD COLUMN "cashSettledAt" DATETIME;
ALTER TABLE "WorkShift" ADD COLUMN "cashSettledByUserId" TEXT;
ALTER TABLE "WorkShift" ADD COLUMN "cashSettlementNote" TEXT;

CREATE TABLE "FinanceActionEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "placeId" TEXT NOT NULL,
  "shiftId" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "actionType" TEXT NOT NULL,
  "beforeKind" TEXT,
  "beforeAmountMinor" INTEGER,
  "afterKind" TEXT,
  "afterAmountMinor" INTEGER,
  "reason" TEXT NOT NULL,
  "effectiveFrom" DATETIME NOT NULL,
  "referenceId" TEXT,
  "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("actionType" IN ('SPECIAL_PRICE_SET','EXEMPTION_SET','RETURN_TO_GROUP_DEFAULT')),
  CHECK ("beforeAmountMinor" IS NULL OR "beforeAmountMinor" >= 0),
  CHECK ("afterAmountMinor" IS NULL OR "afterAmountMinor" >= 0)
);

CREATE INDEX "GroupStudentFeeOverride_createdShiftId_idx" ON "GroupStudentFeeOverride"("createdShiftId");
CREATE INDEX "GroupStudentFeeOverride_endedShiftId_idx" ON "GroupStudentFeeOverride"("endedShiftId");
CREATE INDEX "Payment_reversalShiftId_reversedAt_idx" ON "Payment"("reversalShiftId", "reversedAt");
CREATE INDEX "FinanceActionEvent_shiftId_occurredAt_idx" ON "FinanceActionEvent"("shiftId","occurredAt");
CREATE INDEX "FinanceActionEvent_studentId_occurredAt_idx" ON "FinanceActionEvent"("studentId","occurredAt");
CREATE INDEX "FinanceActionEvent_groupId_occurredAt_idx" ON "FinanceActionEvent"("groupId","occurredAt");
CREATE INDEX "FinanceActionEvent_placeId_occurredAt_idx" ON "FinanceActionEvent"("placeId","occurredAt");

UPDATE "LocalInstallation"
SET "schemaVersion" = 14,
    "updatedAt" = CURRENT_TIMESTAMP;
