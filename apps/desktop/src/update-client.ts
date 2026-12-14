import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { validateSignedUpdateManifest } from "@teacher-manager/domain";
import type { SignedUpdateManifest } from "@teacher-manager/shared";
import { compareVersions } from "./version.js";
export { compareVersions } from "./version.js";

const MAX_UPDATE_BYTES=500*1024*1024;
function assertPackageTarget(manifest:SignedUpdateManifest["manifest"],platform:string,arch:string){
  if(manifest.platform!==platform)throw new Error("UPDATE_PLATFORM_MISMATCH");
  if(manifest.arch!==arch)throw new Error("UPDATE_ARCH_MISMATCH");
  const url=new URL(manifest.packageUrl);if(url.protocol!=="https:")throw new Error("UPDATE_HTTPS_REQUIRED");
}
export function assertDirectUpgradeSupported(manifest:SignedUpdateManifest["manifest"],currentVersion:string){
  if(compareVersions(manifest.version,currentVersion)<=0)throw new Error("UPDATE_NOT_NEWER");
  if(manifest.minimumVersion&&compareVersions(currentVersion,manifest.minimumVersion)<0)throw new Error(`UPDATE_DIRECT_UPGRADE_UNSUPPORTED:${manifest.minimumVersion}`);
}
async function sha256File(path:string){const bytes=await readFile(path);return createHash("sha256").update(bytes).digest("hex");}

export async function checkForSignedUpdate(input:{controlServiceUrl:string;platform:string;arch:string;currentVersion:string;publicKeyPem:string}) {
  const url=new URL("/v1/updates/latest",input.controlServiceUrl);url.searchParams.set("platform",input.platform);url.searchParams.set("arch",input.arch);url.searchParams.set("currentVersion",input.currentVersion);
  const response=await fetch(url);if(response.status===404)return null;if(response.status===409){const body=await response.json().catch(()=>null) as any;throw new Error(body?.error?.code??"UPDATE_DIRECT_PATH_UNAVAILABLE");}if(!response.ok)throw new Error(`UPDATE_CHECK_HTTP_${response.status}`);
  const signed=await response.json() as SignedUpdateManifest;const manifest=validateSignedUpdateManifest(signed,input.publicKeyPem);assertPackageTarget(manifest,input.platform,input.arch);assertDirectUpgradeSupported(manifest,input.currentVersion);return signed;
}

export async function downloadAndStageSignedUpdate(input:{signed:SignedUpdateManifest;publicKeyPem:string;stagingDir:string;platform:string;arch:string;currentVersion:string}){
  const manifest=validateSignedUpdateManifest(input.signed,input.publicKeyPem);assertPackageTarget(manifest,input.platform,input.arch);assertDirectUpgradeSupported(manifest,input.currentVersion);await mkdir(input.stagingDir,{recursive:true});
  const response=await fetch(manifest.packageUrl);if(!response.ok||!response.body)throw new Error(`UPDATE_DOWNLOAD_HTTP_${response.status}`);const declared=Number(response.headers.get("content-length")??0);if(declared>MAX_UPDATE_BYTES)throw new Error("UPDATE_PACKAGE_TOO_LARGE");
  const target=join(input.stagingDir,`${manifest.version}-${basename(new URL(manifest.packageUrl).pathname)||"update.exe"}`);let received=0;const hash=createHash("sha256");
  const src=Readable.fromWeb(response.body as any);src.on("data",(chunk:Buffer)=>{received+=chunk.length;if(received>MAX_UPDATE_BYTES)src.destroy(new Error("UPDATE_PACKAGE_TOO_LARGE"));hash.update(chunk);});
  try{await pipeline(src,createWriteStream(target,{flags:"wx"}));}catch(error){await rm(target,{force:true});throw error;}
  if(hash.digest("hex")!==manifest.packageSha256.toLowerCase()){await rm(target,{force:true});throw new Error("UPDATE_PACKAGE_HASH_MISMATCH");}
  if((await stat(target)).size!==received)throw new Error("UPDATE_STAGED_SIZE_MISMATCH");if((await sha256File(target))!==manifest.packageSha256.toLowerCase())throw new Error("UPDATE_STAGED_HASH_MISMATCH");return {path:target,manifest};
}

export async function applyStagedSignedUpdate(input:{path:string;signed:SignedUpdateManifest;publicKeyPem:string;platform:string;arch:string;currentVersion:string}){
  const manifest=validateSignedUpdateManifest(input.signed,input.publicKeyPem);assertPackageTarget(manifest,input.platform,input.arch);assertDirectUpgradeSupported(manifest,input.currentVersion);if(!input.path)throw new Error("UPDATE_PATH_REQUIRED");if((await sha256File(input.path))!==manifest.packageSha256.toLowerCase())throw new Error("UPDATE_STAGED_HASH_MISMATCH");
  if(input.platform!=="win32"||!input.path.toLowerCase().endsWith(".exe"))throw new Error("UPDATE_INSTALLER_FORMAT_UNSUPPORTED");
  const child=spawn(input.path,["/S"],{detached:true,stdio:"ignore",shell:false,windowsHide:true});child.unref();return {started:true};
}
