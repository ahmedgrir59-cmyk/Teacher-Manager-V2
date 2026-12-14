import type { Server } from "node:http";
import { pathToFileURL } from "node:url";
import type { LeasePayload } from "@teacher-manager/shared";
import { createApp } from "./app.js";
import { reconcileStudentEntitlements } from "./student-entitlement-reconciler.js";
import { setRuntimeEntitlement } from "./runtime-entitlement.js";
import { migrateLegacySensitiveCardData, setDataProtectionKey } from "./data-protection.js";
export type LocalApiServer = { server: Server; port: number; host: "127.0.0.1" };
export async function startLocalApi(port=0, entitlement?: LeasePayload, rendererDistPath?: string, dataProtectionKeyBase64?: string):Promise<LocalApiServer>{const host="127.0.0.1" as const;if(dataProtectionKeyBase64){setDataProtectionKey(dataProtectionKeyBase64);await migrateLegacySensitiveCardData();}const app=createApp({...(entitlement?{entitlement}:{}),...(rendererDistPath?{rendererDistPath}:{})});if(entitlement)await reconcileStudentEntitlements(entitlement);return await new Promise((resolve,reject)=>{const server=app.listen(port,host,()=>{const address=server.address();if(!address||typeof address==="string")return reject(new Error("LOCAL_API_ADDRESS_UNAVAILABLE"));resolve({server,port:address.port,host});});server.once("error",reject);});}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const local=await startLocalApi(Number(process.env.TM_LOCAL_API_PORT??3000));console.log(`Teacher Manager local API listening on http://${local.host}:${local.port}`);}

export { startGuardianRelaySync, syncGuardianOutboxOnce } from "./messaging/relay-sync.js";
export { closePrisma } from "./db.js";

export async function refreshLocalEntitlement(entitlement: LeasePayload) { setRuntimeEntitlement(entitlement); await reconcileStudentEntitlements(entitlement); }
