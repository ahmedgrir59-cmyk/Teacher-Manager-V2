import { createPublicKey, verify } from "node:crypto";
import type { LeasePayload, SignedLeaseEnvelope } from "@teacher-manager/shared";

function assertLeasePayload(value: LeasePayload): LeasePayload {
  const finiteNonNegativeInteger = (n: unknown) => Number.isInteger(n) && Number(n) >= 0;
  if (!value || typeof value !== "object") throw new Error("LICENSE_PAYLOAD_INVALID");
  if (!value.licenseId || !value.deviceId || !value.processNonce || value.processNonce.length < 16) throw new Error("LICENSE_PAYLOAD_INVALID");
  if (!finiteNonNegativeInteger(value.deviceGeneration) || !finiteNonNegativeInteger(value.paidStudentSlots) || !finiteNonNegativeInteger(value.graceStudentSlots) || !finiteNonNegativeInteger(value.entitlementVersion)) throw new Error("LICENSE_PAYLOAD_INVALID");
  if (!Number.isFinite(Date.parse(value.issuedAt)) || !Number.isFinite(Date.parse(value.expiresAt))) throw new Error("LICENSE_PAYLOAD_INVALID");
  if (!value.features || typeof value.features !== "object" || Object.values(value.features).some((v) => typeof v !== "boolean")) throw new Error("LICENSE_PAYLOAD_INVALID");
  return value;
}

export function canonicalizeLeasePayload(payload: LeasePayload): Buffer {
  const parsed = assertLeasePayload(payload);
  const stable = {
    ...parsed,
    features: Object.fromEntries(Object.entries(parsed.features).sort(([a], [b]) => a.localeCompare(b)))
  };
  return Buffer.from(JSON.stringify(stable), "utf8");
}

export function validateLeaseEnvelope(
  envelope: SignedLeaseEnvelope,
  publicKeyPem: string,
  expected: { deviceId: string; processNonce: string; now?: Date }
): LeasePayload {
  const payload = assertLeasePayload(envelope.payload);
  if (payload.deviceId !== expected.deviceId) throw new Error("LICENSE_DEVICE_MISMATCH");
  if (payload.processNonce !== expected.processNonce) throw new Error("LICENSE_PROCESS_NONCE_MISMATCH");
  const now = expected.now ?? new Date();
  if (new Date(payload.expiresAt).getTime() <= now.getTime()) throw new Error("LICENSE_LEASE_EXPIRED");
  const ok = verify(null, canonicalizeLeasePayload(payload), createPublicKey(publicKeyPem), Buffer.from(envelope.signatureBase64, "base64"));
  if (!ok) throw new Error("LICENSE_SIGNATURE_INVALID");
  return payload;
}

export type StudentServiceState = "ACTIVE" | "GRACE" | "PENDING_PAYMENT";

export function computeStudentServiceState(
  ordinal: number,
  paidStudentSlots: number,
  graceStudentSlots: number
): StudentServiceState {
  if (!Number.isInteger(ordinal) || ordinal <= 0) throw new Error("STUDENT_ORDINAL_INVALID");
  if (!Number.isInteger(paidStudentSlots) || paidStudentSlots < 0 || !Number.isInteger(graceStudentSlots) || graceStudentSlots < 0) throw new Error("STUDENT_CAPACITY_INVALID");
  if (ordinal <= paidStudentSlots) return "ACTIVE";
  if (ordinal <= paidStudentSlots + graceStudentSlots) return "GRACE";
  return "PENDING_PAYMENT";
}

export function validateLeaseSignatureOnly(
  envelope: SignedLeaseEnvelope,
  publicKeyPem: string,
  now = new Date()
): LeasePayload {
  const payload = assertLeasePayload(envelope.payload);
  if (new Date(payload.expiresAt).getTime() <= now.getTime()) throw new Error("LICENSE_LEASE_EXPIRED");
  const ok = verify(null, canonicalizeLeasePayload(payload), createPublicKey(publicKeyPem), Buffer.from(envelope.signatureBase64, "base64"));
  if (!ok) throw new Error("LICENSE_SIGNATURE_INVALID");
  return payload;
}
