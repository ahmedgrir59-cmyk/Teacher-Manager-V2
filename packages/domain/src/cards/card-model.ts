export function cardNeedsFirstScan(input: { exportedAt: Date | null; firstScannedAt: Date | null; status: string }): boolean {
  return input.status === "ACTIVE" && Boolean(input.exportedAt) && !input.firstScannedAt;
}

export function cardBatchCode(now: Date, suffix: string): string {
  const compact = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `CARDS-${compact}-${suffix.toUpperCase()}`;
}
