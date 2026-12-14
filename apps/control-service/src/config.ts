import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";

export type ControlConfig = {
  port: number;
  host: string;
  adminToken: string;
  licensePrivateKeyPem: string;
  licensePublicKeyPem: string;
  licenseKeyId: string;
  updatePrivateKeyPem: string;
  updatePublicKeyPem: string;
  updateKeyId: string;
  licenseTimeZone: string;
  relayProviderUrl?: string;
  relayProviderToken?: string;
  relayCallbackToken?: string;
  relayMaxAttempts: number;
  relayRetryBaseSeconds: number;
  relayRetryMaxSeconds: number;
  relayWorkerIntervalMs: number;
  requireHttps: boolean;
  activationRateLimitPerMinute: number;
  sessionRateLimitPerMinute: number;
  adminRateLimitPerMinute: number;
  relayApiRateLimitPerMinute: number;
  relayCallbackRateLimitPerMinute: number;
  updateQueryRateLimitPerMinute: number;
  controlSessionRetentionDays: number;
  relayRetentionDays: number;
  auditRetentionDays: number;
  housekeepingIntervalMs: number;
  trustProxyHops: number;
};

function readKey(pathValue: string | undefined, inlineValue: string | undefined, label: string): string {
  if (inlineValue?.includes("PRIVATE KEY")) return inlineValue;
  if (pathValue) return readFileSync(pathValue, "utf8");
  throw new Error(`${label}_PRIVATE_KEY_MISSING`);
}

function positiveInt(raw: string | undefined, fallback: number, label: string, max: number): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0 || value > max) throw new Error(`${label}_INVALID`);
  return value;
}
function nonNegativeInt(raw: string | undefined, fallback: number, label: string, max: number): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`${label}_INVALID`);
  return value;
}

function validateRelayProviderUrl(raw: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const parsed = new URL(value);
  const local = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(env.NODE_ENV !== "production" && local)) throw new Error("RELAY_PROVIDER_HTTPS_REQUIRED");
  return parsed.toString();
}
function publicKeyFingerprint(privateKeyPem:string){return createPublicKey(privateKeyPem).export({type:"spki",format:"der"}).toString("base64");}
function assertTimeZone(value:string){try{new Intl.DateTimeFormat("en-US",{timeZone:value}).format(new Date());return value;}catch{throw new Error("LICENSE_TIMEZONE_INVALID");}}

export function readControlConfig(env: NodeJS.ProcessEnv = process.env): ControlConfig {
  const licensePrivateKeyPem = readKey(env.TM_LICENSE_PRIVATE_KEY_FILE, env.TM_LICENSE_PRIVATE_KEY_PEM, "LICENSE");
  const updatePrivateKeyPem = readKey(env.TM_UPDATE_PRIVATE_KEY_FILE, env.TM_UPDATE_PRIVATE_KEY_PEM, "UPDATE");
  if(publicKeyFingerprint(licensePrivateKeyPem)===publicKeyFingerprint(updatePrivateKeyPem))throw new Error("SIGNING_KEYS_MUST_DIFFER");
  const adminToken = env.TM_CONTROL_ADMIN_TOKEN?.trim();
  if (!adminToken || adminToken.length < 24) throw new Error("CONTROL_ADMIN_TOKEN_WEAK_OR_MISSING");
  const port = positiveInt(env.PORT, 8787, "CONTROL_PORT", 65535);
  const relayProviderUrl = validateRelayProviderUrl(env.TM_RELAY_PROVIDER_URL, env);
  const relayProviderToken = env.TM_RELAY_PROVIDER_TOKEN?.trim();
  const relayCallbackToken = env.TM_RELAY_CALLBACK_TOKEN?.trim();
  if (relayCallbackToken && relayCallbackToken.length < 24) throw new Error("RELAY_CALLBACK_TOKEN_WEAK");
  const requireHttps = env.TM_CONTROL_REQUIRE_HTTPS?.trim() ? env.TM_CONTROL_REQUIRE_HTTPS.trim() === "1" : env.NODE_ENV === "production";
  const trustProxyHops = nonNegativeInt(env.TM_CONTROL_TRUST_PROXY_HOPS, env.NODE_ENV === "production" ? 1 : 0, "CONTROL_TRUST_PROXY_HOPS", 10);
  const licenseTimeZone = assertTimeZone(env.TM_LICENSE_TIMEZONE?.trim() || "Africa/Cairo");
  if(env.NODE_ENV==="production"){
    if(!requireHttps)throw new Error("CONTROL_HTTPS_REQUIRED_IN_PRODUCTION");
    if(trustProxyHops<1)throw new Error("CONTROL_TRUST_PROXY_REQUIRED_IN_PRODUCTION");
    if(relayProviderUrl&&!relayProviderToken)throw new Error("RELAY_PROVIDER_TOKEN_REQUIRED_IN_PRODUCTION");
    if(relayProviderUrl&&!relayCallbackToken)throw new Error("RELAY_CALLBACK_TOKEN_REQUIRED_IN_PRODUCTION");
  }
  return {
    port,
    host: env.HOST?.trim() || "0.0.0.0",
    adminToken,
    licensePrivateKeyPem,
    licensePublicKeyPem: createPublicKey(licensePrivateKeyPem).export({ type: "spki", format: "pem" }).toString(),
    licenseKeyId: env.TM_LICENSE_KEY_ID?.trim() || "license-key-v1",
    updatePrivateKeyPem,
    updatePublicKeyPem: createPublicKey(updatePrivateKeyPem).export({ type: "spki", format: "pem" }).toString(),
    updateKeyId: env.TM_UPDATE_KEY_ID?.trim() || "update-key-v1",
    licenseTimeZone,
    ...(relayProviderUrl ? { relayProviderUrl } : {}),
    ...(relayProviderToken ? { relayProviderToken } : {}),
    ...(relayCallbackToken ? { relayCallbackToken } : {}),
    relayMaxAttempts: positiveInt(env.TM_RELAY_MAX_ATTEMPTS, 8, "RELAY_MAX_ATTEMPTS", 100),
    relayRetryBaseSeconds: positiveInt(env.TM_RELAY_RETRY_BASE_SECONDS, 30, "RELAY_RETRY_BASE_SECONDS", 86_400),
    relayRetryMaxSeconds: positiveInt(env.TM_RELAY_RETRY_MAX_SECONDS, 3600, "RELAY_RETRY_MAX_SECONDS", 604_800),
    relayWorkerIntervalMs: positiveInt(env.TM_RELAY_WORKER_INTERVAL_MS, 5000, "RELAY_WORKER_INTERVAL_MS", 3_600_000),
    requireHttps,
    activationRateLimitPerMinute: positiveInt(env.TM_ACTIVATION_RATE_LIMIT_PER_MINUTE, 20, "ACTIVATION_RATE_LIMIT", 100_000),
    sessionRateLimitPerMinute: positiveInt(env.TM_SESSION_RATE_LIMIT_PER_MINUTE, 240, "SESSION_RATE_LIMIT", 100_000),
    adminRateLimitPerMinute: positiveInt(env.TM_ADMIN_RATE_LIMIT_PER_MINUTE, 120, "ADMIN_RATE_LIMIT", 100_000),
    relayApiRateLimitPerMinute: positiveInt(env.TM_RELAY_API_RATE_LIMIT_PER_MINUTE, 240, "RELAY_API_RATE_LIMIT", 100_000),
    relayCallbackRateLimitPerMinute: positiveInt(env.TM_RELAY_CALLBACK_RATE_LIMIT_PER_MINUTE, 1200, "RELAY_CALLBACK_RATE_LIMIT", 100_000),
    updateQueryRateLimitPerMinute: positiveInt(env.TM_UPDATE_QUERY_RATE_LIMIT_PER_MINUTE, 120, "UPDATE_QUERY_RATE_LIMIT", 100_000),
    controlSessionRetentionDays: positiveInt(env.TM_CONTROL_SESSION_RETENTION_DAYS, 30, "CONTROL_SESSION_RETENTION_DAYS", 3650),
    relayRetentionDays: positiveInt(env.TM_RELAY_RETENTION_DAYS, 180, "RELAY_RETENTION_DAYS", 3650),
    auditRetentionDays: positiveInt(env.TM_AUDIT_RETENTION_DAYS, 730, "AUDIT_RETENTION_DAYS", 3650),
    housekeepingIntervalMs: positiveInt(env.TM_HOUSEKEEPING_INTERVAL_MS, 21_600_000, "HOUSEKEEPING_INTERVAL_MS", 86_400_000),
    trustProxyHops
  };
}
