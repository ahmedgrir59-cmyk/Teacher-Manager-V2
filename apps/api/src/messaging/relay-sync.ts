import { createHash } from "node:crypto";
import type { RelayPushResponse, SignedLeaseEnvelope } from "@teacher-manager/shared";
import { relayMessageContentHash } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { claimMessageBatch, completeMessageDelivery } from "./outbox-service.js";
import { reconcileCommunicationAutomationFallbacks, runOverdueCommunicationAutomations } from "../automations/communication-automation-service.js";
import { reconcileScheduledReportFallbacks, runDueScheduledReports } from "../reports/scheduled-report-service.js";

function terminalRelayStatus(value:string|undefined|null){return value==="DELIVERED"||value==="READ"||value==="FAILED_PERMANENT";}

function cloudRelayEventKey(value:string){return createHash("sha256").update(value,"utf8").digest("hex");}
async function applyRelayResult(row:any,result:any){const db=getPrisma(),now=new Date();if(result.status==="SENT"){await db.guardianMessageOutbox.update({where:{id:row.id},data:{status:"SENT",relayMessageId:result.relayMessageId,relayStatus:result.providerStatus??"SENT",remoteMessageId:result.remoteMessageId??null,sentAt:row.sentAt??now,lockedAt:null,lastError:null,lastSyncedAt:now}});return "sent";}if(result.status==="DEAD_LETTERED"||result.retryable===false){await db.guardianMessageOutbox.update({where:{id:row.id},data:{status:"FAILED",relayMessageId:result.relayMessageId,relayStatus:"FAILED_PERMANENT",remoteMessageId:result.remoteMessageId??row.remoteMessageId??null,lastError:result.error??"RELAY_MAX_ATTEMPTS_EXCEEDED",lockedAt:null,lastSyncedAt:now}});return "failed";}if(result.status==="FAILED"){await db.guardianMessageOutbox.update({where:{id:row.id},data:{status:"FAILED",relayMessageId:result.relayMessageId,relayStatus:"FAILED",remoteMessageId:result.remoteMessageId??row.remoteMessageId??null,lastError:result.error??"RELAY_DELIVERY_FAILED",lockedAt:null,lastSyncedAt:now,availableAt:new Date(Date.now()+60_000)}});return "failed";}await db.guardianMessageOutbox.update({where:{id:row.id},data:{status:"PENDING",relayMessageId:result.relayMessageId,relayStatus:result.providerStatus??"PENDING",remoteMessageId:result.remoteMessageId??row.remoteMessageId??null,lockedAt:null,lastError:null,lastSyncedAt:now,availableAt:new Date(Date.now()+30_000)}});return "pending";}

export async function externalCommunicationEnabled(){const row=await getPrisma().communicationMasterSetting.findUnique({where:{id:"MAIN"}});return row?.enabled!==false;}

export async function syncGuardianOutboxOnce(controlServiceUrl: string, leaseEnvelope: SignedLeaseEnvelope, limit = 20) {
  if(!(await externalCommunicationEnabled())) return { claimed: 0, sent: 0, pending: 0, failed: 0, paused: true };
  const claimed = await claimMessageBatch(limit);
  if (!claimed.length) return { claimed: 0, sent: 0, pending: 0, failed: 0 };
  try {
    const response = await fetch(new URL("/v1/relay/messages", controlServiceUrl), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        leaseEnvelope,
        messages: claimed.map((row:any) => ({
          localMessageId: row.id, eventKey: cloudRelayEventKey(row.eventKey), channel: row.channel,
          messageType: row.messageType, destination: row.destination,
          recipientName: row.recipientName, title: row.title, body: row.body,
          payload: JSON.parse(row.payloadJson || "{}"), contentHash: relayMessageContentHash({eventKey:cloudRelayEventKey(row.eventKey),channel:row.channel,messageType:row.messageType,destination:row.destination,recipientName:row.recipientName,title:row.title,body:row.body,payload:JSON.parse(row.payloadJson||"{}")})
        }))
      })
    });
    if (!response.ok) throw new Error(`RELAY_HTTP_${response.status}`);
    const body = await response.json() as RelayPushResponse;
    let sent=0,pending=0,failed=0;
    for (const result of body.results) {const row=claimed.find((item:any)=>item?.id===result.localMessageId) as any;if(!row)continue;const state=await applyRelayResult(row,result);if(state==="sent")sent++;else if(state==="failed")failed++;else pending++;}
    return { claimed: claimed.length, sent, pending, failed };
  } catch (error) {
    for (const row of claimed as any[]) if (row) await completeMessageDelivery(row.id, { ok: false, error: error instanceof Error ? error.message : "RELAY_SYNC_FAILED", retryAfterSeconds: 60 });
    throw error;
  }
}

export async function syncGuardianRelayStatusesOnce(controlServiceUrl:string,leaseEnvelope:SignedLeaseEnvelope,limit=100){const db=getPrisma();const rows=await db.guardianMessageOutbox.findMany({where:{status:"SENT",relayMessageId:{not:null}},orderBy:{lastSyncedAt:"asc"},take:Math.max(1,Math.min(limit,200))});const pending=rows.filter((row:any)=>!terminalRelayStatus(row.relayStatus));if(!pending.length)return {checked:0,updated:0};const response=await fetch(new URL("/v1/relay/status",controlServiceUrl),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({leaseEnvelope,relayMessageIds:pending.map((row:any)=>row.relayMessageId)})});if(!response.ok)throw new Error(`RELAY_STATUS_HTTP_${response.status}`);const body=await response.json() as RelayPushResponse;let updated=0;for(const result of body.results){const row=pending.find((item:any)=>item.relayMessageId===result.relayMessageId);if(!row)continue;await applyRelayResult(row,result);updated++;}return {checked:pending.length,updated};}

export function startGuardianRelaySync(options:{controlServiceUrl:string;leaseEnvelope:SignedLeaseEnvelope;intervalMs?:number;onResult?:(value:unknown)=>void}) {
  let running=false,lastOverdueScanAt=0,lastScheduledReportScanAt=0; const intervalMs=options.intervalMs??20_000;
  const tick=async()=>{if(running)return;running=true;try{
    const fallbackBefore=await reconcileCommunicationAutomationFallbacks(),scheduledFallbackBefore=await reconcileScheduledReportFallbacks();
    let overdue:unknown=null;if(Date.now()-lastOverdueScanAt>=60*60_000){lastOverdueScanAt=Date.now();overdue=await runOverdueCommunicationAutomations();}
    let scheduledReports:unknown=null;if(Date.now()-lastScheduledReportScanAt>=60_000){lastScheduledReportScanAt=Date.now();scheduledReports=await runDueScheduledReports();}
    const push=await syncGuardianOutboxOnce(options.controlServiceUrl,options.leaseEnvelope),status=await syncGuardianRelayStatusesOnce(options.controlServiceUrl,options.leaseEnvelope),fallbackAfter=await reconcileCommunicationAutomationFallbacks(),scheduledFallbackAfter=await reconcileScheduledReportFallbacks();
    options.onResult?.({ok:true,...push,status,automation:{fallbackBefore,fallbackAfter,overdue},scheduledReports:{run:scheduledReports,fallbackBefore:scheduledFallbackBefore,fallbackAfter:scheduledFallbackAfter},at:new Date().toISOString()});
  }catch(e){options.onResult?.({ok:false,error:e instanceof Error?e.message:"SYNC_FAILED",at:new Date().toISOString()});}finally{running=false;}};
  const timer=setInterval(()=>void tick(),intervalMs);timer.unref();void tick();
  return { stop:()=>clearInterval(timer), syncNow:tick };
}
