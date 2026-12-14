import { validateLeaseSignatureOnly } from "@teacher-manager/domain";
import type { SignedLeaseEnvelope } from "@teacher-manager/shared";
import { getControlDb } from "./db.js";

export async function validateActiveLease(envelope: SignedLeaseEnvelope, publicKeyPem: string) {
  const payload = validateLeaseSignatureOnly(envelope, publicKeyPem);
  const license = await getControlDb().license.findUnique({ where: { id: payload.licenseId } });
  if (!license || license.status !== "ACTIVE") throw new Error("LICENSE_NOT_ACTIVE");
  if (license.expiresAt.getTime() <= Date.now()) throw new Error("LICENSE_EXPIRED");
  if (license.activeDeviceId !== payload.deviceId || license.deviceGeneration !== payload.deviceGeneration) throw new Error("LICENSE_DEVICE_REVOKED");
  return { payload, license };
}
