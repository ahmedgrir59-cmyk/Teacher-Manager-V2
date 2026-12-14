import { getControlDb } from "./db.js";
export type HousekeepingConfig={controlSessionRetentionDays:number;relayRetentionDays:number;auditRetentionDays:number};
const days=(value:number)=>value*24*60*60*1000;
export async function runControlHousekeeping(config:HousekeepingConfig,now=new Date()){const db=getControlDb(),sessionCutoff=new Date(now.getTime()-days(config.controlSessionRetentionDays)),relayCutoff=new Date(now.getTime()-days(config.relayRetentionDays)),auditCutoff=new Date(now.getTime()-days(config.auditRetentionDays));const [sessions,relay,audits]=await db.$transaction([db.controlSession.deleteMany({where:{expiresAt:{lt:sessionCutoff}}}),db.relayMessage.deleteMany({where:{status:{in:["SENT","DEAD_LETTERED"]},updatedAt:{lt:relayCutoff}}}),db.adminAudit.deleteMany({where:{createdAt:{lt:auditCutoff}}})]);return {sessions:sessions.count,relay:relay.count,audits:audits.count};}
export function startControlHousekeeping(config:HousekeepingConfig,intervalMs:number){
  let stopped=false,active:Promise<void>|null=null;
  const run=async()=>{try{const result=await runControlHousekeeping(config);if(result.sessions||result.relay||result.audits)console.log("Control housekeeping",result);}catch(error){console.error("Control housekeeping failed",error instanceof Error?error.message:error);}};
  const schedule=()=>{if(stopped||active)return;active=run().finally(()=>{active=null;});};
  const timer=setInterval(schedule,intervalMs);timer.unref();schedule();
  return async()=>{stopped=true;clearInterval(timer);if(active)await active;};
}
