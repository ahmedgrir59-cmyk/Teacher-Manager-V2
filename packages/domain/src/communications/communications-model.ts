export const personalizedFields = [
  "STUDENT_NAME",
  "GROUP",
  "ATTENDANCE_SUMMARY",
  "CURRENT_FINANCIAL_REMAINING",
  "ACADEMIC_STATUS",
] as const;

export type PersonalizedField = (typeof personalizedFields)[number];
export type PersonalizedTarget = { studentId: string; guardianId: string };

export function normalizePersonalizedTargets(targets: PersonalizedTarget[]) {
  return [...new Map(
    targets.map((target) => [
      `${target.studentId}:${target.guardianId}`,
      target,
    ]),
  ).values()].sort((left, right) =>
    `${left.studentId}:${left.guardianId}`.localeCompare(
      `${right.studentId}:${right.guardianId}`,
    ),
  );
}

export function personalizedResultState(
  status?: number,
  hasRows = false,
): "loading" | "empty" | "unauthorized" | "conflict" | "error" | "ready" {
  if (status === undefined) return "loading";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 409) return "conflict";
  if (status >= 400) return "error";
  if (!hasRows) return "empty";
  return "ready";
}

export function personalizedResultMessage(
  replayed: boolean,
  status: string,
) {
  if (replayed) return "أُعيدت نتيجة الطلب السابق دون تكرار.";
  if (status === "partial")
    return "تم قبول الطلب بنتائج جزئية؛ راجع حالة كل مستلم.";
  return "تم قبول طلب الإرسال.";
}
