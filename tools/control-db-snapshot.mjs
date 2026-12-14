import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

const REQUIRED_TABLES=["License","LicenseDevice","ControlSession","RelayMessage","UpdateRelease","AdminAudit"];
function arg(name){const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
function databasePathFromUrl(value){
  const raw=String(value??"").trim();
  if(!raw.startsWith("file:"))throw new Error("CONTROL_DATABASE_URL_MUST_BE_FILE");
  let p=raw.slice(5); if(p.startsWith("//"))p=p.slice(2);
  p=decodeURIComponent(p);
  if(process.platform==="win32"&&/^\/[A-Za-z]:\//.test(p))p=p.slice(1);
  if(!isAbsolute(p))throw new Error("CONTROL_DATABASE_PATH_MUST_BE_ABSOLUTE");
  return resolve(p);
}
function sha256(bytes){return createHash("sha256").update(bytes).digest("hex").toUpperCase();}
function inspectDatabase(path){
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    const quick=String(db.prepare("PRAGMA quick_check").get()?.quick_check??"");
    if(quick!=="ok")throw new Error(`CONTROL_DATABASE_INTEGRITY_FAILED:${quick}`);
    const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>String(x.name)));
    for(const table of REQUIRED_TABLES)if(!tables.has(table))throw new Error(`CONTROL_DATABASE_TABLE_MISSING:${table}`);
    return {quickCheck:quick,tables:REQUIRED_TABLES};
  }finally{db.close();}
}

export async function createControlDatabaseSnapshot({sourcePath,outDir}){
  if(!isAbsolute(sourcePath))throw new Error("CONTROL_DATABASE_PATH_MUST_BE_ABSOLUTE");
  await mkdir(outDir,{recursive:true});
  inspectDatabase(sourcePath);
  const stamp=new Date().toISOString().replace(/[-:.]/g,"").replace("T","-").replace("Z","Z");
  const backupName=`control-service-${stamp}.sqlite`;
  const backupPath=join(outDir,backupName);
  const sourceDb=new DatabaseSync(sourcePath);
  try{await backup(sourceDb,backupPath);}finally{sourceDb.close();}
  await chmod(backupPath,0o600);
  const verified=inspectDatabase(backupPath);
  const bytes=await readFile(backupPath),info=await stat(backupPath);
  const manifest={format:"teacher-manager-control-backup-v1",createdAt:new Date().toISOString(),sourceFile:basename(sourcePath),backupFile:backupName,sizeBytes:info.size,sha256:sha256(bytes),quickCheck:verified.quickCheck,requiredTables:verified.tables};
  const manifestPath=`${backupPath}.manifest.json`;
  await writeFile(manifestPath,JSON.stringify(manifest,null,2)+"\n",{encoding:"utf8",mode:0o600});
  return {backupPath,manifestPath,manifest};
}

if(import.meta.url===`file://${process.argv[1]}`||process.argv[1]?.endsWith("control-db-snapshot.mjs")){
  try{
    const source=arg("--source")?resolve(arg("--source")):databasePathFromUrl(process.env.CONTROL_DATABASE_URL);
    const outDir=resolve(arg("--out-dir")??join(dirname(source),"backups"));
    const result=await createControlDatabaseSnapshot({sourcePath:source,outDir});
    console.log(JSON.stringify({status:"ok",...result},null,2));
  }catch(error){console.error(JSON.stringify({status:"error",code:error instanceof Error?error.message:String(error)}));process.exit(1);}
}
