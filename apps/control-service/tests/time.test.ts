import { describe, expect, it } from "vitest";
import { boundedLeaseExpiry, nextMidnightInTimeZone } from "../src/time.js";
describe("control lease clock",()=>{
  it("ends a session at the next Cairo midnight",()=>{expect(nextMidnightInTimeZone(new Date("2026-09-11T07:00:00Z"),"Africa/Cairo").toISOString()).toBe("2026-09-11T21:00:00.000Z");});
  it("never exceeds license expiry",()=>{expect(boundedLeaseExpiry(new Date("2026-09-11T07:00:00Z"),new Date("2026-09-11T12:00:00Z"),"Africa/Cairo").toISOString()).toBe("2026-09-11T12:00:00.000Z");});
});
