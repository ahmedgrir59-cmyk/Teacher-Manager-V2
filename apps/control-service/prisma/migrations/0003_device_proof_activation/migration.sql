ALTER TABLE "License" ADD COLUMN "activationCodeHash" TEXT;
CREATE UNIQUE INDEX "License_activationCodeHash_key" ON "License"("activationCodeHash");
ALTER TABLE "LicenseDevice" ADD COLUMN "publicKeyPem" TEXT;
ALTER TABLE "LicenseDevice" ADD COLUMN "boundAt" DATETIME;
