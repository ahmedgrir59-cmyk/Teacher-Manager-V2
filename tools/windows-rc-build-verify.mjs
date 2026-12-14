import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const stamp=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
const evidenceDir=join(root,"evidence",`windows-rc-build-${stamp}`);mkdirSync(evidenceDir,{recursive:true});
const npmCli=process.platform==="win32"?join(dirname(process.execPath),"node_modules","npm","bin","npm-cli.js"):null;
const npm=process.platform==="win32"?process.execPath:"npm";
const npmArgs=args=>process.platform==="win32"?[npmCli,...args]:args;
const py=process.platform==="win32"?"python":"python3";
const cargo="cargo";
const sha=file=>createHash("sha256").update(readFileSync(file)).digest("hex").toUpperCase();
function skip(rel){const parts=rel.split(/[\\/]/);return parts.some(p=>["node_modules","dist","target","release-out",".vite","coverage","generated"].includes(p))||rel.startsWith("evidence/windows-")||rel==="package-lock.json";}
function snapshot(){const out={};const walk=d=>{if(!existsSync(d))return;for(const n of readdirSync(d)){const full=join(d,n),rel=relative(root,full).replaceAll("\\","/");if(skip(rel))continue;if(statSync(full).isDirectory())walk(full);else out[rel]=sha(full);}};for(const r of ["apps","packages","native","tools","docs","release"])walk(join(root,r));for(const f of ["package.json","tsconfig.base.json","README.md","PROJECT_STATE.json","HANDOFF_CURRENT_STATE.md","WINDOWS_RC_BUILD_VERIFY.cmd"])if(existsSync(join(root,f)))out[f]=sha(join(root,f));return out;}
function run(label,cmd,args,env={}){const r=spawnSync(cmd,args,{cwd:root,encoding:"utf8",shell:false,env:{...process.env,...env}});writeFileSync(join(evidenceDir,`${label}.stdout.log`),r.stdout??"");writeFileSync(join(evidenceDir,`${label}.stderr.log`),r.stderr??"");process.stdout.write(r.stdout??"");process.stderr.write(r.stderr??"");return{label,command:[cmd,...args].join(" "),exitCode:r.status,signal:r.signal,error:r.error?.message??null};}
const before=snapshot();const results=[];
const env={DATABASE_URL:`file:${join(evidenceDir,"local.db").replaceAll("\\","/")}`,CONTROL_DATABASE_URL:`file:${join(evidenceDir,"control.db").replaceAll("\\","/")}`};
const steps=[
 ["node-version","node",["--version"]],
 ["npm-version",npm,npmArgs(["--version"])],
 ["python-version",py,["--version"]],
 ["cargo-version",cargo,["--version"]],
 ["npm-registry",npm,npmArgs(["ping"])],
 ["npm-install",npm,npmArgs(["install","--no-audit","--no-fund"])],
 ["prisma-generate-all",npm,npmArgs(["run","db:generate:all"])],
 ["prisma-validate-local",npm,npmArgs(["run","db:validate","--workspace","@teacher-manager/api"])],
 ["prisma-validate-control",npm,npmArgs(["run","db:validate","--workspace","@teacher-manager/control-service"])],
 ["native-phase1",npm,npmArgs(["run","smoke:native"])],
 ["native-phase2",npm,npmArgs(["run","smoke:phase2"])],
 ["native-phase3",npm,npmArgs(["run","smoke:phase3"])],
 ["native-phase4",npm,npmArgs(["run","smoke:phase4"])],
 ["native-phase5",npm,npmArgs(["run","smoke:phase5"])],
 ["native-phase6",npm,npmArgs(["run","smoke:phase6"])],
 ["local-prisma-migrations",npm,npmArgs(["run","db:migrate:test"])],
 ["control-prisma-migrations",npm,npmArgs(["run","db:migrate:deploy","--workspace","@teacher-manager/control-service"])],
 ["typecheck",npm,npmArgs(["run","typecheck"])],
 ["tests",npm,npmArgs(["test"])],
 ["release-audit",npm,npmArgs(["run","audit:release"])],
 ["cargo-test",cargo,["test","--manifest-path","native\\security-core\\Cargo.toml"]],
 ["cargo-build",cargo,["build","--release","--manifest-path","native\\security-core\\Cargo.toml"]],
 ["app-build",npm,npmArgs(["run","build"])],
 ["trust-config","node",["release\\validate-trust-config.mjs","release\\trust-config.json"]],
 ["nsis-build",npm,npmArgs(["exec","--","electron-builder","--config","release\\electron-builder.yml","--win","nsis","--x64"])]
];
if(process.platform==="win32"&&!existsSync(npmCli)){const report={generatedAt:new Date().toISOString(),mode:"WINDOWS_RC_BUILD_GATE",finalDecision:"BLOCKED",reason:"NPM_CLI_NOT_FOUND",npmCli,results:[]};writeFileSync(join(evidenceDir,"result.json"),JSON.stringify(report,null,2)+"\n");console.error(`WINDOWS_RC_BUILD_BLOCKED: npm CLI not found at ${npmCli}. EVIDENCE=${evidenceDir}`);process.exit(1);}
if(process.platform!=="win32"){const report={generatedAt:new Date().toISOString(),mode:"WINDOWS_RC_BUILD_GATE",finalDecision:"BLOCKED",reason:"WINDOWS_HOST_REQUIRED",results:[]};writeFileSync(join(evidenceDir,"result.json"),JSON.stringify(report,null,2)+"\n");console.error(`WINDOWS_RC_BUILD_BLOCKED: run on Windows. EVIDENCE=${evidenceDir}`);process.exit(1);}
for(const [label,cmd,args] of steps){const r=run(label,cmd,args,env);results.push(r);if(r.exitCode!==0)break;}
const after=snapshot(),sourceDrift=JSON.stringify(before)!==JSON.stringify(after);const lock=join(root,"package-lock.json"),lockSha256=existsSync(lock)?sha(lock):null;const installers=existsSync(join(root,"release-out"))?readdirSync(join(root,"release-out")).filter(x=>/Teacher-Manager-.*-Setup\.exe$/i.test(x)):[];const passed=results.length===steps.length&&results.every(r=>r.exitCode===0)&&!sourceDrift&&Boolean(lockSha256)&&installers.length>0;
const report={generatedAt:new Date().toISOString(),mode:"WINDOWS_RC_BUILD_GATE",results,sourceDrift,packageLockSha256:lockSha256,installers,finalDecision:passed?"BUILD_GATE_ACCEPT":"BLOCKED",nextGate:passed?"RUN_WINDOWS_PACKAGED_ACCEPTANCE_CHECKLIST":"FIX_BUILD_GATE_FAILURE"};
writeFileSync(join(evidenceDir,"result.json"),JSON.stringify(report,null,2)+"\n");writeFileSync(join(evidenceDir,"source-before.json"),JSON.stringify(before,null,2)+"\n");writeFileSync(join(evidenceDir,"source-after.json"),JSON.stringify(after,null,2)+"\n");
console.log(`\nEVIDENCE=${evidenceDir}`);console.log(passed?"WINDOWS_RC_BUILD_GATE_PASSED":"WINDOWS_RC_BUILD_GATE_BLOCKED");process.exit(passed?0:1);
