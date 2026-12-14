-- Ensure every local database has durable installation metadata for backup/restore
-- compatibility checks. This is forward-only; earlier migrations remain immutable.
INSERT INTO "LocalInstallation" (
    "id",
    "installationId",
    "schemaVersion",
    "createdAt",
    "updatedAt"
)
SELECT
    lower(hex(randomblob(16))),
    'install-' || lower(hex(randomblob(16))),
    9,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "LocalInstallation");

UPDATE "LocalInstallation"
SET "schemaVersion" = 9,
    "updatedAt" = CURRENT_TIMESTAMP;
