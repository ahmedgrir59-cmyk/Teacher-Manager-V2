import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeStorage } from "electron";
const fileName="activation-profile.bin";
export async function loadActivationLicenseId(userDataDir:string){if(!safeStorage.isEncryptionAvailable())throw new Error("ACTIVATION_SECURE_STORAGE_UNAVAILABLE");try{return safeStorage.decryptString(await readFile(join(userDataDir,fileName))).trim()||null;}catch(error:any){if(error?.code==="ENOENT")return null;throw error;}}
export async function saveActivationLicenseId(userDataDir:string,licenseId:string){if(!safeStorage.isEncryptionAvailable())throw new Error("ACTIVATION_SECURE_STORAGE_UNAVAILABLE");await writeFile(join(userDataDir,fileName),safeStorage.encryptString(licenseId.trim()),{mode:0o600});}
