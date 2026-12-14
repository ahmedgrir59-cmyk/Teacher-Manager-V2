import { describe, expect, it } from "vitest";
import { assertDirectUpgradeSupported, compareVersions } from "../src/update-client.js";
describe("signed update client",()=>{
  it("compares semantic numeric versions",()=>{expect(compareVersions("0.6.1","0.6.0")).toBeGreaterThan(0);expect(compareVersions("0.6.0","0.6.0")).toBe(0);expect(compareVersions("0.5.9","0.6.0")).toBeLessThan(0);});
  it("enforces direct upgrade minimumVersion",()=>{const base={version:"0.7.0",platform:"win32",arch:"x64",packageUrl:"https://example.invalid/u.exe",packageSha256:"a".repeat(64),mandatory:true,minimumVersion:"0.6.5",publishedAt:new Date().toISOString()};expect(()=>assertDirectUpgradeSupported(base,"0.6.5")).not.toThrow();expect(()=>assertDirectUpgradeSupported(base,"0.6.4")).toThrow(/UPDATE_DIRECT_UPGRADE_UNSUPPORTED/);expect(()=>assertDirectUpgradeSupported(base,"0.7.0")).toThrow(/UPDATE_NOT_NEWER/);});
});
