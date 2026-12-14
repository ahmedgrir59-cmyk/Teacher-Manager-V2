import { readFile } from "node:fs/promises";
const path=process.argv[2]??"release/trust-config.json";const raw=JSON.parse(await readFile(path,"utf8"));
const bad=(v)=>!v||/PLACEHOLDER|CHANGEME|example\.com|localhost|127\.0\.0\.1/i.test(String(v));
if(bad(raw.controlServiceUrl)||new URL(raw.controlServiceUrl).protocol!=="https:")throw new Error("RELEASE_TRUST_CONTROL_URL_INVALID");
if(bad(raw.licensePublicKeyPem)||!String(raw.licensePublicKeyPem).includes("PUBLIC KEY"))throw new Error("RELEASE_LICENSE_PUBLIC_KEY_INVALID");
if(bad(raw.updatePublicKeyPem)||!String(raw.updatePublicKeyPem).includes("PUBLIC KEY"))throw new Error("RELEASE_UPDATE_PUBLIC_KEY_INVALID");
console.log("trust-config: PASS");
