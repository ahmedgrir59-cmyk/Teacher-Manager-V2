CREATE TABLE "License" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "customerLabel" TEXT,
  "expiresAt" DATETIME NOT NULL,
  "deviceGeneration" INTEGER NOT NULL DEFAULT 1,
  "activeDeviceId" TEXT,
  "paidStudentSlots" INTEGER NOT NULL DEFAULT 0,
  "graceStudentSlots" INTEGER NOT NULL DEFAULT 10,
  "entitlementVersion" INTEGER NOT NULL DEFAULT 1,
  "featuresJson" TEXT NOT NULL DEFAULT '{}',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "LicenseDevice" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "licenseId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "generation" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" DATETIME,
  CONSTRAINT "LicenseDevice_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "License" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "ControlSession" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "licenseId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "deviceGeneration" INTEGER NOT NULL,
  "processNonce" TEXT NOT NULL,
  "appVersion" TEXT NOT NULL,
  "issuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" DATETIME NOT NULL,
  CONSTRAINT "ControlSession_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "License" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "RelayMessage" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "licenseId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "localMessageId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "messageType" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "recipientName" TEXT,
  "title" TEXT,
  "body" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL DEFAULT '{}',
  "contentHash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" DATETIME,
  "remoteMessageId" TEXT,
  "lastError" TEXT,
  "deliveredAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "RelayMessage_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "License" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "UpdateRelease" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "version" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "arch" TEXT NOT NULL,
  "packageUrl" TEXT NOT NULL,
  "packageSha256" TEXT NOT NULL,
  "manifestJson" TEXT NOT NULL,
  "signatureBase64" TEXT NOT NULL,
  "keyId" TEXT NOT NULL,
  "mandatory" BOOLEAN NOT NULL DEFAULT false,
  "minimumVersion" TEXT,
  "publishedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "active" BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE "AdminAudit" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "licenseId" TEXT,
  "action" TEXT NOT NULL,
  "detailJson" TEXT NOT NULL DEFAULT '{}',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminAudit_licenseId_fkey" FOREIGN KEY ("licenseId") REFERENCES "License" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "LicenseDevice_licenseId_deviceId_key" ON "LicenseDevice"("licenseId", "deviceId");
CREATE INDEX "License_status_expiresAt_idx" ON "License"("status", "expiresAt");
CREATE INDEX "LicenseDevice_licenseId_generation_status_idx" ON "LicenseDevice"("licenseId", "generation", "status");
CREATE INDEX "ControlSession_licenseId_expiresAt_idx" ON "ControlSession"("licenseId", "expiresAt");
CREATE INDEX "ControlSession_deviceId_expiresAt_idx" ON "ControlSession"("deviceId", "expiresAt");
CREATE UNIQUE INDEX "RelayMessage_eventKey_key" ON "RelayMessage"("eventKey");
CREATE INDEX "RelayMessage_licenseId_status_availableAt_idx" ON "RelayMessage"("licenseId", "status", "availableAt");
CREATE INDEX "RelayMessage_deviceId_createdAt_idx" ON "RelayMessage"("deviceId", "createdAt");
CREATE UNIQUE INDEX "UpdateRelease_version_platform_arch_key" ON "UpdateRelease"("version", "platform", "arch");
CREATE INDEX "UpdateRelease_platform_arch_active_publishedAt_idx" ON "UpdateRelease"("platform", "arch", "active", "publishedAt");
CREATE INDEX "AdminAudit_licenseId_createdAt_idx" ON "AdminAudit"("licenseId", "createdAt");
