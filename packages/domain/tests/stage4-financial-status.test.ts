import { describe, expect, it } from "vitest";
import { classifyStudentFinancialStatus } from "../src/billing/finance-model.js";

describe("Stage 4 canonical student financial status",()=>{
  it("classifies ledger state without treating no-dues students as paid",()=>{
    expect(classifyStudentFinancialStatus({grossMinor:0,allocatedMinor:0,outstandingMinor:0,arrearsMinor:0})).toBeNull();
    expect(classifyStudentFinancialStatus({grossMinor:10000,allocatedMinor:10000,outstandingMinor:0,arrearsMinor:0})).toBe("PAID");
    expect(classifyStudentFinancialStatus({grossMinor:10000,allocatedMinor:4000,outstandingMinor:6000,arrearsMinor:0})).toBe("PARTIALLY_PAID");
    expect(classifyStudentFinancialStatus({grossMinor:10000,allocatedMinor:0,outstandingMinor:10000,arrearsMinor:0})).toBe("UNPAID");
    expect(classifyStudentFinancialStatus({grossMinor:10000,allocatedMinor:4000,outstandingMinor:6000,arrearsMinor:6000})).toBe("OVERDUE");
  });
});
