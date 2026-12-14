import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeStorage } from "electron";
const fileName="device-auth-key.bin";
export type DeviceCredential={privateKeyPem:string;publicKeyPem:string};
function publicFromPrivate(privateKeyPem:string){return createPublicKey(privateKeyPem).export({type:"spki",format:"pem"}).toString();}
export async function resolveDeviceCredential(userDataDir:string):Promise<DeviceCredential>{
  if(!safeStorage.isEncryptionAvailable())throw new Error("DEVICE_AUTH_SECURE_STORAGE_UNAVAILABLE");
  const path=join(userDataDir,fileName);
  try{const privateKeyPem=safeStorage.decryptString(await readFile(path));return {privateKeyPem,publicKeyPem:publicFromPrivate(privateKeyPem)};}
  catch(error:any){if(error?.code!=="ENOENT")throw error;const pair=generateKeyPairSync("ed25519"),privateKeyPem=pair.privateKey.export({type:"pkcs8",format:"pem"}).toString(),publicKeyPem=pair.publicKey.export({type:"spki",format:"pem"}).toString();await writeFile(path,safeStorage.encryptString(privateKeyPem),{mode:0o600});return {privateKeyPem,publicKeyPem};}
}
