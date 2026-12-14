export type BillingPlanType =
  | "PER_SESSION"
  | "WEEKLY"
  | "MONTHLY"
  | "EVERY_N_MONTHS"
  | "TERM"
  | "YEARLY"
  | "ONE_TIME"
  | "CUSTOM";

const pad = (value: number) => String(value).padStart(2, "0");

export function dateKey(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function parseDateOnly(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("INVALID_DATE");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (dateKey(date) !== value) throw new Error("INVALID_DATE");
  return date;
}

export function addDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

export function daysInMonth(year: number, zeroBasedMonth: number): number {
  return new Date(Date.UTC(year, zeroBasedMonth + 1, 0)).getUTCDate();
}

export function anchoredMonthDate(
  year: number,
  zeroBasedMonth: number,
  anchorDay: number,
): Date {
  return new Date(
    Date.UTC(year, zeroBasedMonth, Math.min(anchorDay, daysInMonth(year, zeroBasedMonth))),
  );
}

export function addAnchoredMonths(
  anchor: Date,
  monthOffset: number,
  anchorDay = anchor.getUTCDate(),
): Date {
  const absoluteMonth = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + monthOffset;
  const year = Math.floor(absoluteMonth / 12);
  const month = absoluteMonth - year * 12;
  return anchoredMonthDate(year, month, anchorDay);
}

export function yearlyDate(year: number, month: number, day: number): Date {
  // Canonical rule: February 29 is billed on February 28 in non-leap years.
  return anchoredMonthDate(year, month - 1, day);
}

export function startOfWeek(date: Date, anchorWeekday: number): Date {
  const delta = (date.getUTCDay() - anchorWeekday + 7) % 7;
  return addDays(date, -delta);
}

export function compareDate(left: Date, right: Date): number {
  return dateKey(left).localeCompare(dateKey(right));
}
