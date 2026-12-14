export const monthlyReportSections = [
  "ATTENDANCE", "GRADES", "CHARGES", "PAYMENTS", "REFUNDS", "REVERSALS",
  "ALLOCATIONS", "CURRENT_REMAINING", "CURRENT_ARREARS",
] as const;
export type MonthlyReportSection = (typeof monthlyReportSections)[number];
export type MonthlyReportFilters = { month: string; placeId: string; groupId: string };
export type MonthlyReportResponse = {
  generatedAt: string; month: string; timezone: string;
  scope: {
    place: { id: string; name: string; code?: string } | null;
    group: { id: string; name: string; status: string } | null;
    mode: string;
    availablePlaces: Array<{ id: string; name: string; code?: string; status?: string }>;
    availableGroups: Array<{ id: string; name: string; status: string; placeId: string; placeName: string }>;
  };
  labels: { currentRemaining: string; currentArrears: string; historicalMonthEndClaim: false };
  summaries: Record<string, Record<string, number | string | boolean | null>>;
  selectedSection?: MonthlyReportSection;
  detail?: { items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number };
};

export function serializeMonthlyReportQuery(
  filters: MonthlyReportFilters,
  section?: MonthlyReportSection,
  page = 1,
  pageSize = 50,
) {
  const query = new URLSearchParams({ month: filters.month });
  if (filters.placeId) query.set("placeId", filters.placeId);
  if (filters.groupId) query.set("groupId", filters.groupId);
  if (section) {
    query.set("section", section);
    query.set("page", String(page));
    query.set("pageSize", String(pageSize));
  }
  return query.toString();
}

export function monthlyReportState(status: number, report?: MonthlyReportResponse | null) {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 400) return "validation";
  if (status === 404) return "not-found";
  if (status >= 400) return "error";
  if (!report) return "loading";
  const populated = Object.values(report.summaries).some((summary) =>
    Object.entries(summary).some(([key, value]) =>
      (key.endsWith("Count") || key === "count") && typeof value === "number" && value > 0),
  );
  return populated ? "success" : "empty";
}

export function monthlyDetailState(
  status: number,
  detail?: MonthlyReportResponse["detail"] | null,
) {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 400) return "validation";
  if (status === 404) return "not-found";
  if (status >= 400) return "error";
  if (!detail) return "loading";
  return detail.items.length ? "success" : "empty";
}

export const monthlyTotalPages = (total: number, pageSize: number) =>
  Math.max(1, Math.ceil(total / pageSize));
