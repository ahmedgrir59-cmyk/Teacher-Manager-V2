import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const sha256=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex").toUpperCase();
export function ensureLocalDatabaseMigrated(databasePath:string,migrationsDir:string):{applied:string[]}{
  if(!existsSync(migrationsDir)) throw new Error("LOCAL_MIGRATIONS_DIRECTORY_MISSING");
  const db=new DatabaseSync(databasePath); const applied:string[]=[];
  try{
    db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
    db.exec(`CREATE TABLE IF NOT EXISTS _TeacherManagerMigration (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, appliedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
    const dirs=readdirSync(migrationsDir,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>x.name).sort();
    for(const name of dirs){const file=join(migrationsDir,name,"migration.sql");if(!existsSync(file))continue;const sql=readFileSync(file,"utf8"),hash=sha256(sql);const row=db.prepare("SELECT sha256 FROM _TeacherManagerMigration WHERE name=?").get(name) as {sha256?:string}|undefined;if(row){if(row.sha256!==hash)throw new Error(`MIGRATION_HASH_MISMATCH:${name}`);continue;}db.exec("BEGIN IMMEDIATE");try{db.exec(sql);db.prepare("INSERT INTO _TeacherManagerMigration(name,sha256) VALUES(?,?)").run(name,hash);db.exec("COMMIT");applied.push(name);}catch(error){db.exec("ROLLBACK");throw error;}}
    return {applied};
  } finally { db.close(); }
}
