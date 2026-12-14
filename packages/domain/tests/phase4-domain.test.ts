import { describe, expect, it } from "vitest";
import { attendanceExceptionDecision, assertValidScore, cardBatchCode, cardNeedsFirstScan, gradePercentage } from "../src/index.js";

describe("Phase 4 domain rules",()=>{
  it("requires explicit outside-group attendance exception",()=>{
    expect(attendanceExceptionDecision({inRoster:true,allowException:false})).toEqual({exceptional:false,reason:null});
    expect(()=>attendanceExceptionDecision({inRoster:false,allowException:false})).toThrow("ATTENDANCE_EXCEPTION_REQUIRED");
    expect(attendanceExceptionDecision({inRoster:false,allowException:true,reason:"approved guest"})).toEqual({exceptional:true,reason:"approved guest"});
  });
  it("validates grade score boundaries",()=>{
    expect(()=>assertValidScore(18,20)).not.toThrow(); expect(gradePercentage(18,20)).toBe(90); expect(()=>assertValidScore(21,20)).toThrow("GRADE_SCORE_INVALID");
  });
  it("tracks pending first-scan state",()=>{
    expect(cardNeedsFirstScan({exportedAt:new Date(),firstScannedAt:null,status:"ACTIVE"})).toBe(true); expect(cardNeedsFirstScan({exportedAt:new Date(),firstScannedAt:new Date(),status:"ACTIVE"})).toBe(false); expect(cardBatchCode(new Date("2026-09-11T04:00:00Z"),"abcd1234")).toMatch(/^CARDS-\d{14}-ABCD1234$/);
  });
});
