import type { LeasePayload } from "@teacher-manager/shared";
export type RuntimeEntitlement = Pick<LeasePayload,"licenseId"|"deviceId"|"deviceGeneration"|"paidStudentSlots"|"graceStudentSlots"|"entitlementVersion"|"features"|"expiresAt">;
let runtimeEntitlement: RuntimeEntitlement | null = null;
export function setRuntimeEntitlement(value: RuntimeEntitlement | null) { runtimeEntitlement = value; }
export function getRuntimeEntitlement(): RuntimeEntitlement | null { return runtimeEntitlement; }
