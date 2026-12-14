import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// Resolve from this script's location, not process.cwd().
// npm workspaces execute lifecycle scripts with the workspace as cwd
// (apps/api on Windows), while Prisma is hoisted to the repository root.
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const apiRoot = resolve(repoRoot, "apps/api");
const testDb = resolve(apiRoot, "prisma/phase3-validation.db");
const prismaCli = resolve(repoRoot, "node_modules/prisma/build/index.js");

if (!existsSync(prismaCli)) {
  console.error(`PRISMA_CLI_NOT_FOUND: ${prismaCli}`);
  process.exit(1);
}

rmSync(testDb, { force: true });
rmSync(`${testDb}-journal`, { force: true });
rmSync(`${testDb}-wal`, { force: true });
rmSync(`${testDb}-shm`, { force: true });

const env = { ...process.env, DATABASE_URL: "file:./phase3-validation.db" };
const result = spawnSync(
  process.execPath,
  [prismaCli, "migrate", "deploy", "--schema", "prisma/schema.prisma"],
  {
    cwd: apiRoot,
    env,
    stdio: "inherit",
    shell: false,
  },
);

rmSync(testDb, { force: true });
rmSync(`${testDb}-journal`, { force: true });
rmSync(`${testDb}-wal`, { force: true });
rmSync(`${testDb}-shm`, { force: true });

if (result.error) {
  console.error("PRISMA_MIGRATE_SPAWN_FAILED", result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
