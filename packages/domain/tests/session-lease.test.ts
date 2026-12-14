import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { LeasePayload } from "@teacher-manager/shared";
import { canonicalizeLeasePayload, computeStudentServiceState, validateLeaseEnvelope } from "../src/licensing/session-lease.js";

function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const payload: LeasePayload = {
    licenseId: "TM-0001",
    deviceId: "device-a",
    deviceGeneration: 3,
    processNonce: "1234567890abcdef",
    issuedAt: "2026-09-10T10:00:00.000Z",
    expiresAt: "2026-09-10T21:00:00.000Z",
    paidStudentSlots: 100,
    graceStudentSlots: 10,
    entitlementVersion: 7,
    features: { attendance: true, cards: false }
  };
  const signatureBase64 = sign(null, canonicalizeLeasePayload(payload), privateKey).toString("base64");
  return { payload, signatureBase64, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

describe("session lease", () => {
  it("accepts an authentic lease bound to the current process and device", () => {
    const f = fixture();
    expect(validateLeaseEnvelope({ payload: f.payload, signatureBase64: f.signatureBase64, keyId: "k1" }, f.publicKeyPem, {
      deviceId: "device-a", processNonce: "1234567890abcdef", now: new Date("2026-09-10T12:00:00Z")
    }).licenseId).toBe("TM-0001");
  });
  it("fails closed on tampering", () => {
    const f = fixture();
    const tampered = { ...f.payload, paidStudentSlots: 999 };
    expect(() => validateLeaseEnvelope({ payload: tampered, signatureBase64: f.signatureBase64, keyId: "k1" }, f.publicKeyPem, {
      deviceId: "device-a", processNonce: "1234567890abcdef", now: new Date("2026-09-10T12:00:00Z")
    })).toThrow("LICENSE_SIGNATURE_INVALID");
  });
  it("maps paid, grace and pending student service states", () => {
    expect(computeStudentServiceState(100, 100, 10)).toBe("ACTIVE");
    expect(computeStudentServiceState(101, 100, 10)).toBe("GRACE");
    expect(computeStudentServiceState(111, 100, 10)).toBe("PENDING_PAYMENT");
  });
});
