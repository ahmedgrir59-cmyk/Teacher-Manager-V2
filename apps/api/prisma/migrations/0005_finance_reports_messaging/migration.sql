ALTER TABLE "Student" ADD COLUMN "guardianEmail" TEXT;
CREATE INDEX "Student_guardianEmail_idx" ON "Student"("guardianEmail");

CREATE TABLE "BillingPlan" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'EGP',
  "intervalMonths" INTEGER,
  "anchorDate" DATETIME,
  "firstDueDate" DATETIME,
  "monthlyDueDay" INTEGER,
  "gracePeriodDays" INTEGER NOT NULL DEFAULT 0,
  "termStart" DATETIME,
  "termEnd" DATETIME,
  "yearlyRenewalMonth" INTEGER,
  "yearlyRenewalDay" INTEGER,
  "customScheduleJson" TEXT,
  "chargeOnPresence" BOOLEAN NOT NULL DEFAULT true,
  "chargeExceptionalAttendance" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CHECK ("type" IN ('PER_SESSION','WEEKLY','MONTHLY','EVERY_N_MONTHS','TERM','YEARLY','ONE_TIME','CUSTOM')),
  CHECK ("amountMinor" > 0),
  CHECK ("intervalMonths" IS NULL OR "intervalMonths" > 0),
  CHECK ("monthlyDueDay" IS NULL OR "monthlyDueDay" BETWEEN 1 AND 31),
  CHECK ("gracePeriodDays" >= 0),
  CHECK ("yearlyRenewalMonth" IS NULL OR "yearlyRenewalMonth" BETWEEN 1 AND 12),
  CHECK ("yearlyRenewalDay" IS NULL OR "yearlyRenewalDay" BETWEEN 1 AND 31)
);
CREATE UNIQUE INDEX "BillingPlan_code_key" ON "BillingPlan"("code");
CREATE INDEX "BillingPlan_status_name_idx" ON "BillingPlan"("status", "name");

CREATE TABLE "StudentBillingEnrollment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'ACTIVE',
  "startDate" DATETIME NOT NULL,
  "generationStartDate" DATETIME NOT NULL,
  "endDate" DATETIME,
  "pauseReason" TEXT,
  "endedReason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "StudentBillingEnrollment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "StudentBillingEnrollment_planId_fkey" FOREIGN KEY ("planId") REFERENCES "BillingPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("state" IN ('ACTIVE','PAUSED','ENDED')),
  CHECK ("endDate" IS NULL OR "endDate" >= "startDate")
);
CREATE INDEX "StudentBillingEnrollment_studentId_state_idx" ON "StudentBillingEnrollment"("studentId", "state");
CREATE INDEX "StudentBillingEnrollment_planId_state_idx" ON "StudentBillingEnrollment"("planId", "state");
CREATE UNIQUE INDEX "one_live_enrollment_per_student_plan" ON "StudentBillingEnrollment"("studentId", "planId") WHERE "state" IN ('ACTIVE','PAUSED');

CREATE TABLE "BillingCharge" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "enrollmentId" TEXT,
  "sourceSessionId" TEXT,
  "sourceType" TEXT NOT NULL,
  "sourceKey" TEXT NOT NULL,
  "periodKey" TEXT,
  "periodLabel" TEXT,
  "description" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'EGP',
  "dueDate" DATETIME NOT NULL,
  "graceDeadline" DATETIME NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "cancelledAt" DATETIME,
  "cancelReason" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "BillingCharge_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BillingCharge_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "StudentBillingEnrollment"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "BillingCharge_sourceSessionId_fkey" FOREIGN KEY ("sourceSessionId") REFERENCES "ScheduledSession"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CHECK ("amountMinor" > 0),
  CHECK ("status" IN ('OPEN','CANCELLED'))
);
CREATE UNIQUE INDEX "BillingCharge_sourceKey_key" ON "BillingCharge"("sourceKey");
CREATE INDEX "BillingCharge_studentId_status_dueDate_idx" ON "BillingCharge"("studentId", "status", "dueDate");
CREATE INDEX "BillingCharge_enrollmentId_periodKey_idx" ON "BillingCharge"("enrollmentId", "periodKey");

CREATE TABLE "ChargeAdjustment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "chargeId" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChargeAdjustment_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "BillingCharge"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ChargeAdjustment_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("amountMinor" <> 0)
);
CREATE INDEX "ChargeAdjustment_chargeId_createdAt_idx" ON "ChargeAdjustment"("chargeId", "createdAt");

CREATE TABLE "Payment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "placeId" TEXT NOT NULL,
  "shiftId" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "reversedByUserId" TEXT,
  "receiptNumber" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'EGP',
  "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
  "status" TEXT NOT NULL DEFAULT 'POSTED',
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "note" TEXT,
  "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt" DATETIME,
  "reverseReason" TEXT,
  "reverseIdempotencyKey" TEXT,
  "reverseRequestHash" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "Payment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Payment_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Payment_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "WorkShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Payment_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Payment_reversedByUserId_fkey" FOREIGN KEY ("reversedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CHECK ("amountMinor" > 0),
  CHECK ("paymentMethod" = 'CASH'),
  CHECK ("status" IN ('POSTED','REVERSED'))
);
CREATE UNIQUE INDEX "Payment_receiptNumber_key" ON "Payment"("receiptNumber");
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");
CREATE UNIQUE INDEX "Payment_reverseIdempotencyKey_key" ON "Payment"("reverseIdempotencyKey");
CREATE INDEX "Payment_studentId_occurredAt_idx" ON "Payment"("studentId", "occurredAt");
CREATE INDEX "Payment_placeId_occurredAt_idx" ON "Payment"("placeId", "occurredAt");
CREATE INDEX "Payment_shiftId_occurredAt_idx" ON "Payment"("shiftId", "occurredAt");

CREATE TABLE "PaymentAllocation" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "paymentId" TEXT NOT NULL,
  "chargeId" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "voidedAt" DATETIME,
  "voidReason" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PaymentAllocation_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "BillingCharge"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("amountMinor" > 0),
  CHECK ("status" IN ('ACTIVE','VOID'))
);
CREATE UNIQUE INDEX "PaymentAllocation_paymentId_chargeId_key" ON "PaymentAllocation"("paymentId", "chargeId");
CREATE INDEX "PaymentAllocation_chargeId_createdAt_idx" ON "PaymentAllocation"("chargeId", "createdAt");

CREATE TABLE "FinanceTransaction" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "placeId" TEXT NOT NULL,
  "shiftId" TEXT,
  "createdByUserId" TEXT NOT NULL,
  "transactionType" TEXT NOT NULL,
  "referenceType" TEXT NOT NULL,
  "referenceId" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'EGP',
  "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "metadataJson" TEXT NOT NULL DEFAULT '{}',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("transactionType" IN ('CHARGE','ADJUSTMENT','PAYMENT','REVERSAL')),
  CHECK ("amountMinor" <> 0)
);
CREATE INDEX "FinanceTransaction_studentId_occurredAt_idx" ON "FinanceTransaction"("studentId", "occurredAt");
CREATE INDEX "FinanceTransaction_placeId_occurredAt_idx" ON "FinanceTransaction"("placeId", "occurredAt");
CREATE INDEX "FinanceTransaction_referenceType_referenceId_idx" ON "FinanceTransaction"("referenceType", "referenceId");

CREATE TABLE "ReceiptSequence" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "currentValue" INTEGER NOT NULL DEFAULT 0
);
INSERT INTO "ReceiptSequence"("id", "currentValue") VALUES ('MAIN', 0);

CREATE TABLE "GuardianMessageOutbox" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "requestId" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "requestFingerprint" TEXT NOT NULL,
  "studentId" TEXT,
  "createdByUserId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "messageType" TEXT NOT NULL,
  "recipientName" TEXT,
  "destination" TEXT NOT NULL,
  "title" TEXT,
  "body" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" DATETIME,
  "lastError" TEXT,
  "remoteMessageId" TEXT,
  "sentAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "GuardianMessageOutbox_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "GuardianMessageOutbox_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("channel" IN ('WHATSAPP','SMS','EMAIL')),
  CHECK ("status" IN ('PENDING','PROCESSING','SENT','FAILED','CANCELLED')),
  CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "GuardianMessageOutbox_eventKey_key" ON "GuardianMessageOutbox"("eventKey");
CREATE INDEX "GuardianMessageOutbox_requestId_createdAt_idx" ON "GuardianMessageOutbox"("requestId", "createdAt");
CREATE INDEX "GuardianMessageOutbox_status_availableAt_idx" ON "GuardianMessageOutbox"("status", "availableAt");
CREATE INDEX "GuardianMessageOutbox_studentId_createdAt_idx" ON "GuardianMessageOutbox"("studentId", "createdAt");

UPDATE "LocalInstallation" SET "schemaVersion" = 5, "updatedAt" = CURRENT_TIMESTAMP;
