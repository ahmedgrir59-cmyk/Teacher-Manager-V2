import { createServer } from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeLeasePayload } from "@teacher-manager/domain";
import type { LeasePayload } from "@teacher-manager/shared";
import { authorizeStartup } from "../src/startup/startup-gate.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

async function mockControl(handler: (body: any) => any) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const result = handler(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("MOCK_ADDRESS_FAILED");
  closers.push(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  return `http://127.0.0.1:${address.port}`;
}

describe("startup license gate", () => {
  it("accepts only a signed lease bound to the process nonce", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const { privateKey: devicePrivateKey } = generateKeyPairSync("ed25519");
    const url = await mockControl((body) => {
      const payload: LeasePayload = {
        licenseId: body.licenseId, deviceId: body.deviceId, deviceGeneration: 1,
        processNonce: body.processNonce, issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(), paidStudentSlots: 10,
        graceStudentSlots: 10, entitlementVersion: 1, features: { attendance: true }
      };
      return { payload, keyId: "test", signatureBase64: sign(null, canonicalizeLeasePayload(payload), privateKey).toString("base64") };
    });
    const lease = await authorizeStartup({ controlServiceUrl: url, licenseId: "TM-1", deviceId: "DEV-1", devicePrivateKeyPem: devicePrivateKey.export({type:"pkcs8",format:"pem"}).toString(), publicKeyPem: publicKey.export({type:"spki",format:"pem"}).toString(), appVersion: "0.1.0" });
    expect(lease.licenseId).toBe("TM-1");
  });
  it("fails closed when the control service is unavailable", async () => {
    const { privateKey: devicePrivateKey } = generateKeyPairSync("ed25519");
    await expect(authorizeStartup({ controlServiceUrl: "http://127.0.0.1:1", licenseId: "TM-1", deviceId: "DEV-1", devicePrivateKeyPem: devicePrivateKey.export({type:"pkcs8",format:"pem"}).toString(), publicKeyPem: "invalid", appVersion: "0.1.0" })).rejects.toBeTruthy();
  });
});

it("computes the remaining lease lifetime for process expiry", async () => {
  const { millisecondsUntilLeaseExpiry } = await import("../src/startup/startup-gate.js");
  expect(millisecondsUntilLeaseExpiry("2026-09-10T21:00:00Z", Date.parse("2026-09-10T20:59:00Z"))).toBe(60_000);
});
