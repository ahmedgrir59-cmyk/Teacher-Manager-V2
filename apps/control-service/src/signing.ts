import { sign } from "node:crypto";
import { canonicalizeLeasePayload, canonicalizeUpdateManifest } from "@teacher-manager/domain";
import type { LeasePayload, SignedLeaseEnvelope, SignedUpdateManifest } from "@teacher-manager/shared";

export function signLease(payload: LeasePayload, privateKeyPem: string, keyId: string): SignedLeaseEnvelope {
  return { payload, keyId, signatureBase64: sign(null, canonicalizeLeasePayload(payload), privateKeyPem).toString("base64") };
}

export function signUpdateManifest(manifest: SignedUpdateManifest["manifest"], privateKeyPem: string, keyId: string): SignedUpdateManifest {
  return { manifest, keyId, signatureBase64: sign(null, canonicalizeUpdateManifest(manifest), privateKeyPem).toString("base64") };
}
