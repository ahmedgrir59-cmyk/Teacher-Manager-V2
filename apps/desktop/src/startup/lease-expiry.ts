export function millisecondsUntilLeaseExpiry(expiresAt: string, now = Date.now()): number {
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry)) throw new Error("LICENSE_LEASE_EXPIRY_INVALID");
  return Math.max(0, expiry - now);
}
