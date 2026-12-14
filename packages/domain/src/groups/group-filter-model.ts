export const groupStatuses = ["ACTIVE", "INACTIVE", "ARCHIVED"] as const;
export type GroupStatus = (typeof groupStatuses)[number];
export type FilterableGroup = { id: string; name: string; status: GroupStatus; place: { id: string } };
export type GroupFilters = { placeId: string; status: GroupStatus | ""; name: string };
export const normalizeGroupName = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase("ar");
export function filterPermissionScopedGroups<T extends FilterableGroup>(groups: readonly T[], filters: GroupFilters): T[] {
  const normalizedName = normalizeGroupName(filters.name);
  return groups.filter((group) =>
    (!filters.placeId || group.place.id === filters.placeId)
    && (!filters.status || group.status === filters.status)
    && (!normalizedName || normalizeGroupName(group.name).includes(normalizedName)));
}

export const educationStages = ["PRIMARY", "PREPARATORY", "SECONDARY"] as const;
export type EducationStage = (typeof educationStages)[number];
export const educationStageLabelsAr: Record<EducationStage, string> = {
  PRIMARY: "ابتدائي",
  PREPARATORY: "إعدادي",
  SECONDARY: "ثانوي",
};
export const gradeLevelsByEducationStage: Record<EducationStage, readonly string[]> = {
  PRIMARY: ["الصف الأول الابتدائي", "الصف الثاني الابتدائي", "الصف الثالث الابتدائي", "الصف الرابع الابتدائي", "الصف الخامس الابتدائي", "الصف السادس الابتدائي"],
  PREPARATORY: ["الصف الأول الإعدادي", "الصف الثاني الإعدادي", "الصف الثالث الإعدادي"],
  SECONDARY: ["الصف الأول الثانوي", "الصف الثاني الثانوي", "الصف الثالث الثانوي"],
};
export const groupScheduleModes = ["FIXED", "FLEXIBLE"] as const;
export type GroupScheduleMode = (typeof groupScheduleModes)[number];

export function isEducationStage(value: string): value is EducationStage {
  return (educationStages as readonly string[]).includes(value);
}

export function gradeLevelsForEducationStage(stage: EducationStage): readonly string[] {
  return gradeLevelsByEducationStage[stage];
}

export function isGradeLevelForEducationStage(stage: EducationStage, gradeLevel: string): boolean {
  return gradeLevelsByEducationStage[stage].includes(gradeLevel);
}

export function educationStageForGradeLevel(gradeLevel: string | null | undefined): EducationStage | null {
  if (!gradeLevel) return null;
  for (const stage of educationStages) {
    if (isGradeLevelForEducationStage(stage, gradeLevel)) return stage;
  }
  return null;
}
