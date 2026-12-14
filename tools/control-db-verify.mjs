import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
const REQUIRED_TABLES=["License","LicenseDevice","ControlSession","RelayMessage","UpdateRelease","AdminAudit"];
function arg(name){const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
function sha256(bytes){return createHash("sha256").update(bytes).digest("hex").toUpperCase();}
function inspect(path){const db=new DatabaseSync(path,{readOnly:true});try{const quick=String(db.prepare("PRAGMA quick_check").get()?.quick_check??"");if(quick!=="ok")throw new Error(`CONTROL_BACKUP_INTEGRITY_FAILED:${quick}`);const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>String(x.name)));for(const t of REQUIRED_TABLES)if(!tables.has(t))throw new Error(`CONTROL_BACKUP_TABLE_MISSING:${t}`);return {quickCheck:quick,tables:REQUIRED_TABLES};}finally{db.close();}}
export async function verifyControlDatabaseBackup(manifestPath){
  const absolute=resolve(manifestPath),manifest=JSON.parse(await readFile(absolute,"utf8"));
  if(manifest.format!=="teacher-manager-control-backup-v1")throw new Error("CONTROL_BACKUP_FORMAT_UNSUPPORTED");
  const backupFile=String(manifest.backupFile??"");if(!backupFile||basename(backupFile)!==backupFile)throw new Error("CONTROL_BACKUP_FILE_INVALID");
  const backupPath=resolve(dirname(absolute),backupFile);
  const bytes=await readFile(backupPath),actual=sha256(bytes);
  if(actual!==String(manifest.sha256??"").toUpperCase())throw new Error("CONTROL_BACKUP_HASH_MISMATCH");
  const temp=await mkdtemp(join(tmpdir(),"tm-control-restore-"));
  try{const restored=join(temp,"restored.sqlite");await copyFile(backupPath,restored);const checked=inspect(restored);return {backupPath,sha256:actual,sizeBytes:bytes.length,...checked};}finally{await rm(temp,{recursive:true,force:true});}
}
if(import.meta.url===`file://${process.argv[1]}`||process.argv[1]?.endsWith("control-db-verify.mjs")){
  try{const manifest=arg("--manifest");if(!manifest)throw new Error("CONTROL_BACKUP_MANIFEST_REQUIRED");console.log(JSON.stringify({status:"ok",...(await verifyControlDatabaseBackup(manifest))},null,2));}catch(error){console.error(JSON.stringify({status:"error",code:error instanceof Error?error.message:String(error)}));process.exit(1);}
}
