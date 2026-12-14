import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { canonicalizeLeasePayload, computeStudentServiceState, validateLeaseEnvelope } from "../packages/domain/src/licensing/session-lease.ts";
import { KeyedSerialExecutor } from "../packages/domain/src/concurrency/keyed-serial-executor.ts";
import { secureWindowOptions } from "../apps/desktop/src/security-policy.ts";
import { fetchSessionLease } from "../apps/desktop/src/startup/control-client.ts";
import { millisecondsUntilLeaseExpiry } from "../apps/desktop/src/startup/lease-expiry.ts";
import { sqliteDatabaseUrlForPath } from "../apps/desktop/src/local-storage.ts";

let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

await check("signed lease authenticates and is process/device-bound", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const payload = { licenseId:"TM-1", deviceId:"DEV-1", deviceGeneration:2, processNonce:"1234567890abcdef", issuedAt:"2026-09-10T10:00:00.000Z", expiresAt:"2026-09-10T21:00:00.000Z", paidStudentSlots:100, graceStudentSlots:10, entitlementVersion:3, features:{attendance:true,cards:false} };
  const signatureBase64 = sign(null, canonicalizeLeasePayload(payload), privateKey).toString("base64");
  assert.equal(validateLeaseEnvelope({payload,signatureBase64,keyId:"k1"}, publicKey.export({type:"spki",format:"pem"}).toString(), {deviceId:"DEV-1",processNonce:"1234567890abcdef",now:new Date("2026-09-10T12:00:00Z")}).licenseId,"TM-1");
  assert.throws(() => validateLeaseEnvelope({payload:{...payload,paidStudentSlots:999},signatureBase64,keyId:"k1"}, publicKey.export({type:"spki",format:"pem"}).toString(), {deviceId:"DEV-1",processNonce:"1234567890abcdef",now:new Date("2026-09-10T12:00:00Z")}), /LICENSE_SIGNATURE_INVALID/);
});

await check("student entitlement states preserve paid/grace/pending boundary", async () => {
  assert.equal(computeStudentServiceState(100,100,10),"ACTIVE");
  assert.equal(computeStudentServiceState(101,100,10),"GRACE");
  assert.equal(computeStudentServiceState(111,100,10),"PENDING_PAYMENT");
});

await check("same-key async work is serialized", async () => {
  const executor = new KeyedSerialExecutor(); const order=[]; let release; const gate=new Promise(r=>release=r);
  const a=executor.run("x",async()=>{order.push("a:start");await gate;order.push("a:end")}); await Promise.resolve();
  const b=executor.run("x",async()=>{order.push("b:start")}); await Promise.resolve(); assert.deepEqual(order,["a:start"]); release(); await Promise.all([a,b]); assert.deepEqual(order,["a:start","a:end","b:start"]);
});

await check("Electron renderer security defaults are locked", async () => {
  const o=secureWindowOptions("preload.js","http://127.0.0.1:4567");
  assert.equal(o.webPreferences.contextIsolation,true); assert.equal(o.webPreferences.nodeIntegration,false); assert.equal(o.webPreferences.sandbox,true); assert.equal(o.webPreferences.webSecurity,true); assert.deepEqual(o.webPreferences.additionalArguments,["--tm-api-base-url=http://127.0.0.1:4567"]);
});

await check("control client succeeds against mock relay and fails closed offline", async () => {
  const server=createServer((req,res)=>{let body="";req.on("data",c=>body+=c);req.on("end",()=>{const parsed=JSON.parse(body);res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({payload:{licenseId:parsed.licenseId,deviceId:parsed.deviceId,deviceGeneration:1,processNonce:parsed.processNonce,issuedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),paidStudentSlots:10,graceStudentSlots:10,entitlementVersion:1,features:{}},signatureBase64:"test",keyId:"dev"}))})});
  await new Promise(r=>server.listen(0,"127.0.0.1",r)); const a=server.address(); const base=`http://127.0.0.1:${a.port}`;
  const got=await fetchSessionLease(base,{licenseId:"TM-1",deviceId:"DEV-1",processNonce:"1234567890abcdef",appVersion:"0.1.0"}); assert.equal(got.payload.licenseId,"TM-1"); await new Promise(r=>server.close(r));
  await assert.rejects(fetchSessionLease("http://127.0.0.1:1",{licenseId:"TM-1",deviceId:"DEV-1",processNonce:"1234567890abcdef",appVersion:"0.1.0"},200));
});

await check("foundation SQLite migration applies cleanly", async () => {
  const py=process.platform==="win32"?"python":"python3";
  execFileSync(py,["tools/sqlite-migration-smoke.py"],{stdio:"inherit"});
});

await check("local API source is loopback-only and health route exists", async () => {
  const server=readFileSync("apps/api/src/server.ts","utf8"); const app=readFileSync("apps/api/src/app.ts","utf8");
  assert.match(server,/127\.0\.0\.1/); assert.match(app,/\/api\/v1\/health/); assert.match(app,/x-powered-by/);
});

await check("lease expiry is enforced and boot order is license-first", async () => {
  assert.equal(millisecondsUntilLeaseExpiry("2026-09-10T21:00:00Z", Date.parse("2026-09-10T20:59:00Z")),60000);
  const main=readFileSync("apps/desktop/src/main.ts","utf8");
  const authIndex=main.indexOf("authorizeStartupWithEnvelope(startupConfig)"); const apiIndex=main.indexOf("startLocalApi(0,lease"); assert.ok(authIndex>=0&&apiIndex>=0&&authIndex<apiIndex);
  assert.match(main,/setTimeout\(\(\)\s*=>\s*app\.quit\(\),\s*remainingMs\)/);
});

await check("desktop database path is normalized for local SQLite", async () => {
  assert.equal(sqliteDatabaseUrlForPath("C:\\Users\\Teacher\\AppData\\Teacher Manager\\teacher-manager.db"),"file:C:/Users/Teacher/AppData/Teacher Manager/teacher-manager.db");
  const main=readFileSync("apps/desktop/src/main.ts","utf8"); assert.match(main,/app\.getPath\("userData"\)/);
});

console.log(`NATIVE_FOUNDATION_SMOKE ${passed}/9 PASS`);
