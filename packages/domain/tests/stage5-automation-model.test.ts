import { describe, expect, it } from "vitest";
import { automationMoney, normalizeAutomationRouting, renderAutomationTemplate } from "../src/index.js";

describe("Stage 5 communication automation domain",()=>{
  it("renders supported placeholders without inventing missing values",()=>{
    expect(renderAutomationTemplate("تم سداد {{amount}} للطالب {{studentName}} — {{missing}}",{amount:"50.00",studentName:"أحمد"})).toBe("تم سداد 50.00 للطالب أحمد — ");
    expect(automationMoney(5050)).toBe("50.50");
  });

  it("orders fallback channels deterministically and rejects ambiguous routing",()=>{
    expect(normalizeAutomationRouting([{channel:"SMS",priority:2},{channel:"WHATSAPP",priority:1},{channel:"EMAIL",priority:3,enabled:false}])).toEqual([
      {channel:"WHATSAPP",priority:1,enabled:true},
      {channel:"SMS",priority:2,enabled:true},
    ]);
    expect(()=>normalizeAutomationRouting([{channel:"WHATSAPP",priority:1},{channel:"SMS",priority:1}])).toThrow("AUTOMATION_PRIORITY_DUPLICATE");
    expect(()=>normalizeAutomationRouting([{channel:"SMS",priority:1},{channel:"SMS",priority:2}])).toThrow("AUTOMATION_CHANNEL_DUPLICATE");
  });
});
