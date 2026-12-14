ALTER TABLE "RelayMessage" ADD COLUMN "sensitivePurgedAt" DATETIME;

UPDATE "RelayMessage"
SET
  "destination" = '',
  "recipientName" = NULL,
  "title" = NULL,
  "body" = '',
  "payloadJson" = '{}',
  "sensitivePurgedAt" = COALESCE("sensitivePurgedAt", CURRENT_TIMESTAMP)
WHERE "deliveredAt" IS NOT NULL
   OR UPPER(COALESCE("providerStatus", '')) IN ('DELIVERED', 'READ');
