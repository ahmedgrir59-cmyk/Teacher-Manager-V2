export type AttendanceStatus = "PRESENT" | "LATE";

export function normalizeCredential(value: string): string {
  return value.normalize("NFKC").trim();
}

export function attendanceExceptionDecision(input: {
  inRoster: boolean;
  allowException: boolean;
  reason?: string | null;
}): { exceptional: boolean; reason: string | null } {
  if (input.inRoster) return { exceptional: false, reason: null };
  const reason = input.reason?.trim() ?? "";
  if (!input.allowException || reason.length < 3) {
    throw new Error("ATTENDANCE_EXCEPTION_REQUIRED");
  }
  return { exceptional: true, reason };
}
