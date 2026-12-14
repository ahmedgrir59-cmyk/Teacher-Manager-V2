import { spawnSync } from "node:child_process";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const steps = [
  ["native smoke", ["run", "smoke:native"]],
  ["Prisma generate", ["run", "db:generate"]],
  ["fresh SQLite migration", ["run", "db:migrate:test"]],
  ["TypeScript typecheck", ["run", "typecheck"]],
  ["shared/domain build", ["run", "build:shared"], ["run", "build:domain"]],
  ["tests", ["run", "test"]],
  ["full build", ["run", "build"]],
  ["Rust security core", ["run", "test:rust"]]
];

for (const [name, ...commands] of steps) {
  console.log(`\n=== ${name} ===`);
  for (const args of commands) {
    const result = spawnSync(npm, args, { stdio: "inherit", shell: false });
    if (result.status !== 0) {
      console.error(`FOUNDATION_GATE_FAILED: ${name}`);
      process.exit(result.status ?? 1);
    }
  }
}
console.log("\nFOUNDATION_REQUIRED_GATES_PASSED");
