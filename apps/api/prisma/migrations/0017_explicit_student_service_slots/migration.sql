-- Explicit service-slot allocation. Registration order remains independent from licensed service slots.
ALTER TABLE Student ADD COLUMN serviceSlotOrdinal INTEGER;
ALTER TABLE Student ADD COLUMN serviceSlotAssignedAt DATETIME;
CREATE UNIQUE INDEX Student_serviceSlotOrdinal_key ON Student(serviceSlotOrdinal);
UPDATE Student SET serviceSlotOrdinal = activationOrdinal WHERE activationOrdinal <= COALESCE((SELECT MAX(activationOrdinal) FROM Student WHERE serviceStatus IN ('ACTIVE','GRACE')),0);
UPDATE "LocalInstallation" SET "schemaVersion" = 17, "updatedAt" = CURRENT_TIMESTAMP;
