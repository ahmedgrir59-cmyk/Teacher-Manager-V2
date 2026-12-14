import { createPrivateKey, createPublicKey } from "node:crypto";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
function arg(name){const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
async function parseEnvFile(path){if(!path)return {};const text=await readFile(resolve(path),"utf8"),out={};for(const raw of text.split(/\r?\n/)){const line=raw.trim();if(!line||line.startsWith("#"))continue;const ix=line.indexOf("=");if(ix<1)continue;const k=line.slice(0,ix).trim();let v=line.slice(ix+1).trim();if((v.startsWith('"')&&v.endsWith('"'))||(v.startsWith("'")&&v.endsWith("'")))v=v.slice(1,-1);out[k]=v;}return out;}
function fileDbPath(value){const raw=String(value??"").trim();if(!raw.startsWith("file:"))throw new Error("CONTROL_DATABASE_URL_MUST_BE_FILE");let p=decodeURIComponent(raw.slice(5));if(p.startsWith("//"))p=p.slice(2);if(process.platform==="win32"&&/^\/[A-Za-z]:\//.test(p))p=p.slice(1);if(!isAbsolute(p))throw new Error("CONTROL_DATABASE_PATH_MUST_BE_ABSOLUTE");return resolve(p);}
function positiveInt(value,name){const n=Number(value);if(!Number.isInteger(n)||n<1)throw new Error(`${name}_INVALID`);return n;}
async function privatePem(env,prefix){const file=env[`TM_${prefix}_PRIVATE_KEY_FILE`]?.trim();const inline=env[`TM_${prefix}_PRIVATE_KEY_PEM`]?.trim();if(file&&inline)throw new Error(`${prefix}_PRIVATE_KEY_SOURCE_AMBIGUOUS`);if(file){if(!isAbsolute(file))throw new Error(`${prefix}_PRIVATE_KEY_FILE_MUST_BE_ABSOLUTE`);await access(file,constants.R_OK);return readFile(file,"utf8");}if(inline)return inline;throw new Error(`${prefix}_PRIVATE_KEY_MISSING`);}
function keyFingerprint(pem){const key=createPrivateKey(pem);if(key.asymmetricKeyType!=="ed25519")throw new Error("SIGNING_KEY_MUST_BE_ED25519");return createPublicKey(key).export({type:"spki",format:"der"}).toString("hex");}
export async function runControlProductionPreflight(inputEnv){
  const env=inputEnv;if(env.NODE_ENV!=="production")throw new Error("CONTROL_NODE_ENV_NOT_PRODUCTION");
  const admin=env.TM_CONTROL_ADMIN_TOKEN?.trim()??"";if(admin.length<24)throw new Error("CONTROL_ADMIN_TOKEN_WEAK_OR_MISSING");
  if(env.TM_CONTROL_REQUIRE_HTTPS!=="1")throw new Error("CONTROL_HTTPS_REQUIRED_IN_PRODUCTION");positiveInt(env.TM_CONTROL_TRUST_PROXY_HOPS,"CONTROL_TRUST_PROXY_HOPS");
  const zone=env.TM_LICENSE_TIMEZONE?.trim()||"Africa/Cairo";try{new Intl.DateTimeFormat("en-US",{timeZone:zone}).format(new Date());}catch{throw new Error("LICENSE_TIMEZONE_INVALID");}
  const dbPath=fileDbPath(env.CONTROL_DATABASE_URL);const parent=dirname(dbPath);await mkdir(parent,{recursive:true});await access(parent,constants.R_OK|constants.W_OK);
  const licensePem=await privatePem(env,"LICENSE"),updatePem=await privatePem(env,"UPDATE");if(keyFingerprint(licensePem)===keyFingerprint(updatePem))throw new Error("SIGNING_KEYS_MUST_DIFFER");
  const provider=env.TM_RELAY_PROVIDER_URL?.trim();if(provider){const u=new URL(provider);if(u.protocol!=="https:")throw new Error("RELAY_PROVIDER_HTTPS_REQUIRED");if((env.TM_RELAY_PROVIDER_TOKEN?.trim()??"").length<24)throw new Error("RELAY_PROVIDER_TOKEN_REQUIRED_IN_PRODUCTION");if((env.TM_RELAY_CALLBACK_TOKEN?.trim()??"").length<24)throw new Error("RELAY_CALLBACK_TOKEN_REQUIRED_IN_PRODUCTION");}
  return {status:"ready",databasePath:dbPath,databaseParentWritable:true,licenseKeySource:env.TM_LICENSE_PRIVATE_KEY_FILE?"file":"inline",updateKeySource:env.TM_UPDATE_PRIVATE_KEY_FILE?"file":"inline",relayProviderConfigured:Boolean(provider),timeZone:zone,trustProxyHops:Number(env.TM_CONTROL_TRUST_PROXY_HOPS)};
}
if(import.meta.url===`file://${process.argv[1]}`||process.argv[1]?.endsWith("control-production-preflight.mjs")){
  try{const fromFile=await parseEnvFile(arg("--env-file"));const result=await runControlProductionPreflight({...process.env,...fromFile});console.log(JSON.stringify(result,null,2));}catch(error){console.error(JSON.stringify({status:"error",code:error instanceof Error?error.message:String(error)}));process.exit(1);}
}
