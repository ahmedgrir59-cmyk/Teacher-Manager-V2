export type StudentServiceState = "ACTIVE" | "GRACE" | "PENDING_PAYMENT" | "REVOKED";

export type LeasePayload = {
  licenseId: string;
  deviceId: string;
  deviceGeneration: number;
  processNonce: string;
  issuedAt: string;
  expiresAt: string;
  paidStudentSlots: number;
  graceStudentSlots: number;
  entitlementVersion: number;
  features: Record<string, boolean>;
};

export type SignedLeaseEnvelope = {
  payload: LeasePayload;
  signatureBase64: string;
  keyId: string;
};
