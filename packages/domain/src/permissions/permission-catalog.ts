export const permissionKeys = [
  "ASSISTANTS_MANAGE",
  "PLACES_MANAGE",
  "STUDENTS_VIEW",
  "STUDENTS_CREATE",
  "STUDENTS_UPDATE",
  "STUDENTS_SERVICE_ACTIVATE",
  "STUDENTS_ARCHIVE",
  "GROUPS_VIEW",
  "GROUPS_CREATE",
  "GROUPS_UPDATE",
  "GROUPS_ARCHIVE",
  "GROUPS_ASSIGN_STUDENT",
  "SCHEDULING_VIEW",
  "SCHEDULING_MANAGE",
  "ATTENDANCE_VIEW",
  "ATTENDANCE_RECORD",
  "ATTENDANCE_EXCEPTION",
  "ATTENDANCE_CANCEL",
  "GRADES_VIEW",
  "GRADES_MANAGE",
  "GRADES_RECORD",
  "CARDS_VIEW",
  "CARDS_EXPORT",
  "BILLING_VIEW",
  "BILLING_MANAGE","BILLING_SPECIAL_PRICE","BILLING_EXEMPT",
  "PAYMENTS_VIEW",
  "PAYMENTS_COLLECT",
  "PAYMENTS_REVERSE",
  "REPORTS_VIEW",
  "COMMUNICATIONS_VIEW",
  "COMMUNICATIONS_SEND",
] as const;

export type PermissionKey = (typeof permissionKeys)[number];

export const ownerPermissionSet = new Set<PermissionKey>(permissionKeys);

export function isPermissionKey(value: string): value is PermissionKey {
  return (permissionKeys as readonly string[]).includes(value);
}
