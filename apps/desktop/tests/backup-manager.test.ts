import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseBackup, validateDatabaseBackup } from "../src/backup-manager.js";
const dirs:string[]=[];afterEach(async()=>{while(dirs.length)await rm(dirs.pop()!,{recursive:true,force:true});});
describe("backup manager",()=>{it("hashes a consistent SQLite snapshot and rejects tampering",async()=>{const dir=await mkdtemp(join(tmpdir(),"tm-backup-"));dirs.push(dir);const dbPath=join(dir,"db.sqlite"),backup=join(dir,"backup.sqlite");const db=new DatabaseSync(dbPath);db.exec("CREATE TABLE LocalInstallation(id TEXT PRIMARY KEY, schemaVersion INTEGER NOT NULL, createdAt TEXT NOT NULL); INSERT INTO LocalInstallation VALUES('x',6,CURRENT_TIMESTAMP); CREATE TABLE t(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO t(value) VALUES('ok');");db.close();const manifest=await createDatabaseBackup(dbPath,backup,"0.6.0");expect((await validateDatabaseBackup(backup)).sha256).toBe(manifest.sha256);const bytes=await readFile(backup);if(!bytes.length)throw new Error("BACKUP_EMPTY");bytes[bytes.length-1]=bytes[bytes.length-1]!^1;await writeFile(backup,bytes);await expect(validateDatabaseBackup(backup)).rejects.toThrow("BACKUP_HASH_MISMATCH");});});
