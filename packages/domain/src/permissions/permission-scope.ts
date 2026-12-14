import type { PermissionKey } from "./permission-catalog.js";

export type LocalAuthScope = {
  role: "OWNER" | "ASSISTANT";
  permissions: readonly PermissionKey[];
  accessiblePlaceIds: readonly string[];
  activePlaceId?: string | null;
};

export function canUsePermission(auth: LocalAuthScope, permission: PermissionKey): boolean {
  return auth.role === "OWNER" || auth.permissions.includes(permission);
}

export function canAccessPlace(auth: LocalAuthScope, placeId: string): boolean {
  return auth.role === "OWNER" || auth.accessiblePlaceIds.includes(placeId);
}

export function canMutateAtPlace(auth: LocalAuthScope, permission: PermissionKey, placeId: string): boolean {
  return canUsePermission(auth, permission) && canAccessPlace(auth, placeId) && auth.activePlaceId === placeId;
}

export function canViewEntityAtPlace(auth: LocalAuthScope, permission: PermissionKey, placeId: string): boolean {
  return canUsePermission(auth, permission) && canAccessPlace(auth, placeId);
}
