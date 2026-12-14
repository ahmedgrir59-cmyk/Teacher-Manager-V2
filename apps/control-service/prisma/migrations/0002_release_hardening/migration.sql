DROP INDEX IF EXISTS "RelayMessage_eventKey_key";
CREATE UNIQUE INDEX IF NOT EXISTS "RelayMessage_licenseId_eventKey_key" ON "RelayMessage"("licenseId","eventKey");
