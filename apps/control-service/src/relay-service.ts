import { getControlDb } from "./db.js";
import { sendWithConfiguredProvider } from "./relay-provider.js";
import { deliveredRelayPurgeData } from "./relay-privacy.js";
const LOCK_TTL_MS=5*60*1000;
export type RelayRuntimeConfig={relayProviderUrl?:string;relayProviderToken?:string;relayMaxAttempts:number;relayRetryBaseSeconds:number;relayRetryMaxSeconds:number};
export function relayRetryDelaySeconds(attempt:number,providerSeconds:number|undefined,config:RelayRuntimeConfig){
  const exponential=Math.min(config.relayRetryMaxSeconds,config.relayRetryBaseSeconds*Math.pow(2,Math.max(0,attempt-1)));
  return Math.min(config.relayRetryMaxSeconds,Math.max(exponential,providerSeconds??0));
}
export async function deliverRelayMessage(id: string, config: RelayRuntimeConfig) {
  const db=getControlDb(),now=new Date(),stale=new Date(Date.now()-LOCK_TTL_MS);
  const claimed=await db.relayMessage.updateMany({where:{id,status:{in:["PENDING","FAILED","PROCESSING"]},availableAt:{lte:now},attempts:{lt:config.relayMaxAttempts},OR:[{lockedAt:null},{lockedAt:{lte:stale}}]},data:{status:"PROCESSING",lockedAt:now}});
  if(!claimed.count)return db.relayMessage.findUnique({where:{id}});
  const row=await db.relayMessage.findUnique({where:{id}});if(!row)return null;
  const providerResult=await sendWithConfiguredProvider(row,config);
  if(!providerResult)return db.relayMessage.update({where:{id},data:{status:"PENDING",lockedAt:null}});
  const attempt=row.attempts+1;
  if(providerResult.ok){const acceptedAt=new Date(),deliveredAt=providerResult.delivered?acceptedAt:null;return db.relayMessage.update({where:{id},data:{status:"SENT",attempts:attempt,remoteMessageId:providerResult.remoteMessageId??null,acceptedAt,deliveredAt,providerStatus:providerResult.providerStatus??"ACCEPTED",providerUpdatedAt:acceptedAt,lockedAt:null,lastError:null,...(providerResult.delivered?deliveredRelayPurgeData(acceptedAt):{})}});}
  const error=providerResult.error??"DELIVERY_FAILED";
  if(providerResult.retryable===false||attempt>=config.relayMaxAttempts)return db.relayMessage.update({where:{id},data:{status:"DEAD_LETTERED",attempts:attempt,lockedAt:null,lastError:error,providerStatus:"FAILED",providerUpdatedAt:new Date()}});
  const delay=relayRetryDelaySeconds(attempt,providerResult.retryAfterSeconds,config);
  return db.relayMessage.update({where:{id},data:{status:"FAILED",attempts:attempt,lockedAt:null,lastError:error,providerStatus:"FAILED",providerUpdatedAt:new Date(),availableAt:new Date(Date.now()+delay*1000)}});
}
export function startRelayWorker(config:RelayRuntimeConfig,intervalMs=5000){
  let stopped=false,active:Promise<void>|null=null;
  const run=async()=>{
    if(!config.relayProviderUrl)return;
    try{const rows=await getControlDb().relayMessage.findMany({where:{status:{in:["PENDING","FAILED","PROCESSING"]},attempts:{lt:config.relayMaxAttempts},availableAt:{lte:new Date()}},orderBy:{availableAt:"asc"},take:20});for(const row of rows)await deliverRelayMessage(row.id,config);}catch(error){console.error("Relay worker tick failed",error instanceof Error?error.message:error);}
  };
  const schedule=()=>{if(stopped||active||!config.relayProviderUrl)return;active=run().finally(()=>{active=null;});};
  const timer=setInterval(schedule,intervalMs);timer.unref();schedule();
  return async()=>{stopped=true;clearInterval(timer);if(active)await active;};
}
