import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");const stamp=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");const evidenceDir=join(root,"evidence",`windows-phase5-${stamp}`);mkdirSync(evidenceDir,{recursive:true});const npm=process.platform==="win32"?"npm.cmd":"npm";
const sha=f=>createHash("sha256").update(readFileSync(f)).digest("hex").toUpperCase();
function skip(rel){const parts=rel.split(/[\\/]/);return parts.some(p=>["node_modules","dist","target",".vite","coverage"].includes(p))||rel.startsWith("evidence/windows-phase5-")||rel==="package-lock.json";}
function snapshot(){const out={};const walk=d=>{for(const n of readdirSync(d)){const full=join(d,n),rel=relative(root,full).replaceAll("\\","/");if(skip(rel))continue;if(statSync(full).isDirectory())walk(full);else out[rel]=sha(full);}};for(const r of ["apps","packages","native","tools","docs"])walk(join(root,r));for(const f of ["package.json","tsconfig.base.json","README.md","PROJECT_STATE.json","WINDOWS_PHASE5_VERIFY.cmd"])if(existsSync(join(root,f)))out[f]=sha(join(root,f));return out;}
function run(label,cmd,args){const r=spawnSync(cmd,args,{cwd:root,encoding:"utf8",shell:false,env:process.env});writeFileSync(join(evidenceDir,`${label}.stdout.log`),r.stdout??"");writeFileSync(join(evidenceDir,`${label}.stderr.log`),r.stderr??"");process.stdout.write(r.stdout??"");process.stderr.write(r.stderr??"");return{label,command:[cmd,...args].join(" "),exitCode:r.status,signal:r.signal,error:r.error?.message??null};}
const before=snapshot(),results=[];const steps=[
 ["npm-install",npm,["install","--no-audit","--no-fund"]],
 ["prisma-generate",npm,["run","db:generate"]],
 ["native-foundation",npm,["run","smoke:native"]],
 ["native-phase2",npm,["run","smoke:phase2"]],
 ["native-phase3",npm,["run","smoke:phase3"]],
 ["native-phase4",npm,["run","smoke:phase4"]],
 ["native-phase5",npm,["run","smoke:phase5"]],
 ["sqlite-migrations",npm,["run","db:migrate:test"]],
 ["typecheck",npm,["run","typecheck"]],
 ["tests",npm,["run","test"]],
 ["build",npm,["run","build"]],
 ["rust-security-core",npm,["run","test:rust"]],
];
for(const [label,cmd,args] of steps){const r=run(label,cmd,args);results.push(r);if(r.exitCode!==0)break;}
const after=snapshot(),sourceDrift=JSON.stringify(before)!==JSON.stringify(after),lock=join(root,"package-lock.json"),lockSha256=existsSync(lock)?sha(lock):null;const passed=results.length===steps.length&&results.every(r=>r.exitCode===0)&&!sourceDrift&&Boolean(lockSha256);const report={generatedAt:new Date().toISOString(),mode:"PHASE1_TO_PHASE5_HOST_ACCEPTANCE",results,sourceDrift,packageLockSha256:lockSha256,finalDecision:passed?"ACCEPT":"BLOCKED"};writeFileSync(join(evidenceDir,"result.json"),JSON.stringify(report,null,2)+"\n");writeFileSync(join(evidenceDir,"source-before.json"),JSON.stringify(before,null,2)+"\n");writeFileSync(join(evidenceDir,"source-after.json"),JSON.stringify(after,null,2)+"\n");console.log(`\nEVIDENCE=${evidenceDir}`);console.log(passed?"PHASE5_WINDOWS_HOST_GATES_PASSED":"PHASE5_WINDOWS_HOST_GATES_BLOCKED");process.exit(passed?0:1);
