export type ChargeProjectionInput = {
  id: string;
  amountMinor: number;
  adjustmentMinor?: number;
  allocatedMinor?: number;
  dueDate: string | Date;
  status?: "OPEN" | "CANCELLED";
};

export type AllocationDecision = {
  chargeId: string;
  amountMinor: number;
};

export function chargeGrossMinor(input: Pick<ChargeProjectionInput, "amountMinor" | "adjustmentMinor">): number {
  return Math.max(0, input.amountMinor + (input.adjustmentMinor ?? 0));
}

export function chargeRemainingMinor(input: ChargeProjectionInput): number {
  if (input.status === "CANCELLED") return 0;
  return Math.max(0, chargeGrossMinor(input) - (input.allocatedMinor ?? 0));
}

export function allocateOldestFirst(
  paymentAvailableMinor: number,
  charges: ChargeProjectionInput[],
): AllocationDecision[] {
  if (!Number.isInteger(paymentAvailableMinor) || paymentAvailableMinor < 0) throw new Error("INVALID_PAYMENT_AMOUNT");
  let remaining = paymentAvailableMinor;
  const ordered = [...charges].sort((left, right) => {
    const dateOrder = new Date(left.dueDate).getTime() - new Date(right.dueDate).getTime();
    return dateOrder || left.id.localeCompare(right.id);
  });
  const allocations: AllocationDecision[] = [];
  for (const charge of ordered) {
    if (remaining <= 0) break;
    const chargeRemaining = chargeRemainingMinor(charge);
    if (chargeRemaining <= 0) continue;
    const amountMinor = Math.min(remaining, chargeRemaining);
    allocations.push({ chargeId: charge.id, amountMinor });
    remaining -= amountMinor;
  }
  return allocations;
}

export function paymentUnappliedMinor(paymentAmountMinor: number, allocations: Array<{ amountMinor: number }>): number {
  return Math.max(0, paymentAmountMinor - allocations.reduce((sum, row) => sum + row.amountMinor, 0));
}

export type StudentFinancialStatus = "PAID" | "PARTIALLY_PAID" | "UNPAID" | "OVERDUE";

export function classifyStudentFinancialStatus(input: {
  grossMinor: number;
  allocatedMinor: number;
  outstandingMinor: number;
  arrearsMinor: number;
}): StudentFinancialStatus | null {
  const grossMinor = Math.max(0, input.grossMinor);
  const allocatedMinor = Math.max(0, input.allocatedMinor);
  const outstandingMinor = Math.max(0, input.outstandingMinor);
  const arrearsMinor = Math.max(0, input.arrearsMinor);
  if (grossMinor <= 0) return null;
  if (outstandingMinor <= 0) return "PAID";
  if (arrearsMinor > 0) return "OVERDUE";
  if (allocatedMinor > 0) return "PARTIALLY_PAID";
  return "UNPAID";
}
