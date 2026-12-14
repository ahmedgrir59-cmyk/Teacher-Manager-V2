export function assertValidScore(score: number, maxScore: number): void {
  if (!Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0 || score < 0 || score > maxScore) {
    throw new Error("GRADE_SCORE_INVALID");
  }
}

export function gradePercentage(score: number, maxScore: number): number {
  assertValidScore(score, maxScore);
  return Math.round((score / maxScore) * 10000) / 100;
}
