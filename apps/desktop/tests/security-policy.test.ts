import { describe, expect, it } from "vitest";
import { secureWindowOptions } from "../src/security-policy.js";

describe("Electron security policy", () => {
  it("keeps renderer isolated and passes only the loopback API URL", () => {
    const options = secureWindowOptions("C:/app/preload.js", "http://127.0.0.1:43111");
    expect(options.webPreferences?.contextIsolation).toBe(true);
    expect(options.webPreferences?.nodeIntegration).toBe(false);
    expect(options.webPreferences?.sandbox).toBe(true);
    expect(options.webPreferences?.webSecurity).toBe(true);
    expect(options.webPreferences?.additionalArguments).toEqual(["--tm-api-base-url=http://127.0.0.1:43111"]);
  });
});
