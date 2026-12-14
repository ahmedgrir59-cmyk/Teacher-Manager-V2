import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

export function verifyWithNativeCore(input:{message:Buffer;signatureBase64:string;publicKeyPem:string}){
  if(!app.isPackaged) return true;
  const exe=join(process.resourcesPath,"security-core","teacher-manager-security-core.exe");
  if(!existsSync(exe)) throw new Error("NATIVE_SECURITY_CORE_MISSING");
  const result=spawnSync(exe,["verify","--public-key-pem-base64",Buffer.from(input.publicKeyPem,"utf8").toString("base64"),"--message-base64",input.message.toString("base64"),"--signature-base64",input.signatureBase64],{shell:false,windowsHide:true,encoding:"utf8",timeout:5000});
  if(result.error||result.status!==0||!String(result.stdout).includes("OK")) throw new Error("NATIVE_SIGNATURE_VERIFICATION_FAILED");
  return true;
}
