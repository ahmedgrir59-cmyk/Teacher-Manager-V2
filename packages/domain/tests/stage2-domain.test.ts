import { describe, expect, it } from "vitest";
import { educationStageForGradeLevel, isGradeLevelForEducationStage } from "../src/index.js";

describe("Stage 2 canonical student academic classification",()=>{
  it("derives education stage from canonical grade without persisted duplicate state",()=>{
    expect(educationStageForGradeLevel("الصف السادس الابتدائي")).toBe("PRIMARY");
    expect(educationStageForGradeLevel("الصف الثاني الإعدادي")).toBe("PREPARATORY");
    expect(educationStageForGradeLevel("الصف الثالث الثانوي")).toBe("SECONDARY");
    expect(educationStageForGradeLevel("Legacy Grade")).toBeNull();
    expect(isGradeLevelForEducationStage("PRIMARY","الصف الأول الثانوي")).toBe(false);
  });
});
