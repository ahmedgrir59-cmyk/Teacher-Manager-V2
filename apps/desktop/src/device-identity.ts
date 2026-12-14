import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeStorage } from "electron";

function deriveDeviceId(secret: string) { return `DEV-${createHash("sha256").update(secret).digest("hex").slice(0,32).toUpperCase()}`; }
export async function resolveDeviceId(userDataDir:string, override?:string) {
  if (override?.trim()) return override.trim();
  const path=join(userDataDir,"device-identity.bin");
  if (!safeStorage.isEncryptionAvailable()) {
    if (process.env.TM_ALLOW_INSECURE_DEV_DEVICE_ID === "1") return deriveDeviceId(process.env.TM_DEV_DEVICE_SECRET || "teacher-manager-insecure-dev-only");
    throw new Error("DEVICE_SECURE_STORAGE_UNAVAILABLE");
  }
  try { const encrypted=await readFile(path); return deriveDeviceId(safeStorage.decryptString(encrypted)); }
  catch (error:any) {
    if (error?.code !== "ENOENT") throw error;
    const secret=randomBytes(32).toString("base64url"); await writeFile(path,safeStorage.encryptString(secret),{mode:0o600}); return deriveDeviceId(secret);
  }
}
