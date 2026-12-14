import type { SignedLeaseEnvelope } from "./licensing.js";

export type RelayMessageInput = {
  localMessageId: string;
  eventKey: string;
  channel: "WHATSAPP" | "SMS" | "EMAIL";
  messageType: string;
  destination: string;
  recipientName?: string | null;
  title?: string | null;
  body: string;
  payload?: unknown;
  contentHash: string;
};

export type RelayMessageResult = {
  localMessageId: string;
  relayMessageId: string;
  status: "PENDING" | "SENT" | "FAILED" | "DEAD_LETTERED";
  retryable?: boolean;
  providerStatus?: string | null;
  deliveredAt?: string | null;
  remoteMessageId?: string | null;
  error?: string | null;
};

export type RelayPushRequest = { leaseEnvelope: SignedLeaseEnvelope; messages: RelayMessageInput[] };
export type RelayPushResponse = { results: RelayMessageResult[] };

export type SignedUpdateManifest = {
  manifest: {
    version: string;
    platform: string;
    arch: string;
    packageUrl: string;
    packageSha256: string;
    mandatory: boolean;
    minimumVersion?: string | null;
    publishedAt: string;
  };
  signatureBase64: string;
  keyId: string;
};
