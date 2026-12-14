import { createPublicKey, verify } from "node:crypto";
import type { SignedUpdateManifest } from "@teacher-manager/shared";

export function canonicalizeUpdateManifest(manifest: SignedUpdateManifest["manifest"]): Buffer {
  const normalized = {
    version: String(manifest.version),
    platform: String(manifest.platform),
    arch: String(manifest.arch),
    packageUrl: String(manifest.packageUrl),
    packageSha256: String(manifest.packageSha256).toLowerCase(),
    mandatory: Boolean(manifest.mandatory),
    minimumVersion: manifest.minimumVersion ?? null,
    publishedAt: String(manifest.publishedAt)
  };
  if (!/^\w[\w.-]*$/.test(normalized.version)) throw new Error("UPDATE_VERSION_INVALID");
  if (!/^[a-f0-9]{64}$/.test(normalized.packageSha256)) throw new Error("UPDATE_HASH_INVALID");
  if (!Number.isFinite(Date.parse(normalized.publishedAt))) throw new Error("UPDATE_DATE_INVALID");
  return Buffer.from(JSON.stringify(normalized), "utf8");
}

export function validateSignedUpdateManifest(input: SignedUpdateManifest, publicKeyPem: string): SignedUpdateManifest["manifest"] {
  const data = canonicalizeUpdateManifest(input.manifest);
  const ok = verify(null, data, createPublicKey(publicKeyPem), Buffer.from(input.signatureBase64, "base64"));
  if (!ok) throw new Error("UPDATE_SIGNATURE_INVALID");
  return input.manifest;
}
