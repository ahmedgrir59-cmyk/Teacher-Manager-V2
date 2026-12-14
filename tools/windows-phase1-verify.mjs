import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const evidenceDir = join(root, "evidence", `windows-phase1-${stamp}`);
mkdirSync(evidenceDir, { recursive: true });
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function sha(file) { return createHash("sha256").update(readFileSync(file)).digest("hex").toUpperCase(); }
function shouldSkip(rel) {
  const parts = rel.split(/[\\/]/);
  return parts.some((p) => ["node_modules", "dist", "target", ".vite", "coverage"].includes(p)) ||
    rel.startsWith("evidence/") || rel === "package-lock.json";
}
function sourceSnapshot() {
  const roots = ["apps", "packages", "native", "tools", "docs"];
  const out = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name); const rel = relative(root, full).replaceAll("\\", "/");
      if (shouldSkip(rel)) continue;
      if (statSync(full).isDirectory()) walk(full); else out[rel] = sha(full);
    }
  };
  for (const r of roots) walk(join(root, r));
  for (const f of ["package.json", "tsconfig.base.json", ".env.example", ".gitignore", "README.md", "PROJECT_STATE.json", "WINDOWS_PHASE1_VERIFY.cmd"]) if (existsSync(join(root, f))) out[f] = sha(join(root, f));
  return out;
}
function run(label, command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", shell: false, env: process.env });
  const stdout = result.stdout ?? ""; const stderr = result.stderr ?? "";
  process.stdout.write(stdout); process.stderr.write(stderr);
  writeFileSync(join(evidenceDir, `${label}.stdout.log`), stdout);
  writeFileSync(join(evidenceDir, `${label}.stderr.log`), stderr);
  return { label, command: [command, ...args].join(" "), exitCode: result.status, signal: result.signal, error: result.error?.message ?? null };
}

const before = sourceSnapshot();
const results = [];
results.push(run("npm-install", npm, ["install", "--no-audit", "--no-fund"]));
if (results.at(-1).exitCode === 0) results.push(run("foundation-verify", npm, ["run", "verify:foundation"]));
const after = sourceSnapshot();
const sourceDrift = JSON.stringify(before) !== JSON.stringify(after);
const lockPath = join(root, "package-lock.json");
const lockSha256 = existsSync(lockPath) ? sha(lockPath) : null;
const passed = results.length === 2 && results.every((r) => r.exitCode === 0) && !sourceDrift && Boolean(lockSha256);
const report = { generatedAt: new Date().toISOString(), root, mode: "PHASE1_HOST_ACCEPTANCE", results, sourceDrift, packageLockSha256: lockSha256, finalDecision: passed ? "ACCEPT" : "BLOCKED" };
writeFileSync(join(evidenceDir, "result.json"), JSON.stringify(report, null, 2) + "\n");
writeFileSync(join(evidenceDir, "source-before.json"), JSON.stringify(before, null, 2) + "\n");
writeFileSync(join(evidenceDir, "source-after.json"), JSON.stringify(after, null, 2) + "\n");
console.log(`\nEVIDENCE=${evidenceDir}`);
console.log(passed ? "PHASE1_WINDOWS_HOST_GATES_PASSED" : "PHASE1_WINDOWS_HOST_GATES_BLOCKED");
process.exit(passed ? 0 : 1);
