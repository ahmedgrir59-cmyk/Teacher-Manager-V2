import { randomUUID } from "node:crypto";
import {
  KeyedSerialExecutor,
  addDateDays,
  localDateTimeToUtc,
  localInfo,
  normalizeAutomationRouting,
  type CommunicationAutomationChannel,
} from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { getRuntimeEntitlement } from "../runtime-entitlement.js";
import { enqueueGuardianMessage, messageFingerprint } from "../messaging/outbox-service.js";
import { buildStudentReport, renderGuardianStudentReport } from "./report-service.js";

export type ReportRecurrence="DAILY"|"WEEKLY"|"MONTHLY";
export type ReportAudienceType="ALL_ACTIVE_STUDENTS"|"SELECTED_STUDENTS";
export type ReportRecipientType="GUARDIAN"|"STUDENT"|"BOTH";

const serial=new KeyedSerialExecutor();
const terminalDeliveryStatuses=new Set(["DELIVERED","FAILED"]);
const terminalRunStatuses=new Set(["DELIVERED","PARTIAL","FAILED","EMPTY"]);

function licensed(){
  const entitlement=getRuntimeEntitlement();
  if(!entitlement)return true;
  return entitlement.features.reports===true&&entitlement.features.messaging===true;
}

function safeJson<T>(value:string,fallback:T):T{try{return JSON.parse(value) as T;}catch{return fallback;}}

function dateWeekday(dateKey:string){return new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();}
function pad2(value:number){return String(value).padStart(2,"0");}
function monthDateKey(dateKey:string,day:number,monthOffset=0){
  const [yRaw,mRaw]=dateKey.split("-"),y=Number(yRaw),m=Number(mRaw);
  const total=y*12+(m-1)+monthOffset,year=Math.floor(total/12),month=total%12+1;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function computeReportScheduleNextRunAt(input:{recurrence:ReportRecurrence;localTimeMinutes:number;weekday?:number|null|undefined;dayOfMonth?:number|null|undefined},after=new Date()){
  const today=localInfo(after).dateKey;
  let candidateKey=today;
  if(input.recurrence==="WEEKLY"){
    const weekday=input.weekday??0,current=dateWeekday(today),delta=(weekday-current+7)%7;
    candidateKey=addDateDays(today,delta);
  }else if(input.recurrence==="MONTHLY"){
    candidateKey=monthDateKey(today,input.dayOfMonth??1,0);
  }
  let candidate=localDateTimeToUtc(candidateKey,input.localTimeMinutes);
  if(candidate<=after){
    if(input.recurrence==="DAILY")candidateKey=addDateDays(candidateKey,1);
    else if(input.recurrence==="WEEKLY")candidateKey=addDateDays(candidateKey,7);
    else candidateKey=monthDateKey(today,input.dayOfMonth??1,1);
    candidate=localDateTimeToUtc(candidateKey,input.localTimeMinutes);
  }
  return candidate;
}

export function reportPeriodForDue(dueAt:Date,lookbackDays:number){
  const dueKey=localInfo(dueAt).dateKey,to=addDateDays(dueKey,-1),from=addDateDays(to,-(Math.max(1,lookbackDays)-1));
  return {from,to};
}

function destinationFor(student:any,recipientType:"GUARDIAN"|"STUDENT",channel:CommunicationAutomationChannel){
  if(recipientType==="GUARDIAN"){
    if(channel==="EMAIL")return student.guardianEmail?{destination:student.guardianEmail,recipientName:student.guardianName??null}:null;
    return student.guardianPhone?{destination:student.guardianPhone,recipientName:student.guardianName??null}:null;
  }
  if(channel==="EMAIL")return null;
  return student.phone?{destination:student.phone,recipientName:student.fullName??null}:null;
}

async function channelEnabled(channel:CommunicationAutomationChannel){
  const prisma:any=getPrisma(),row=await prisma.communicationChannelSetting.findUnique({where:{channel}});
  return row?.enabled===true;
}

async function refreshRunStatus(runId:string){
  const prisma:any=getPrisma(),run=await prisma.reportScheduleRun.findUnique({where:{id:runId},include:{deliveries:true}});
  if(!run||terminalRunStatuses.has(run.status))return run?.status??"MISSING";
  const deliveries=run.deliveries as any[];
  if(!deliveries.length){
    await prisma.reportScheduleRun.update({where:{id:runId},data:{status:"EMPTY",completedAt:new Date()}});
    return "EMPTY";
  }
  if(deliveries.some(row=>!terminalDeliveryStatuses.has(row.status)))return "ACTIVE";
  const delivered=deliveries.filter(row=>row.status==="DELIVERED").length;
  const status=delivered===deliveries.length?"DELIVERED":delivered===0?"FAILED":"PARTIAL";
  await prisma.reportScheduleRun.update({where:{id:runId},data:{status,completedAt:new Date()}});
  return status;
}

async function queueNextDeliveryChannel(deliveryId:string,reportCache?:Map<string,any>){
  return serial.run(`scheduled-report-delivery:${deliveryId}`,async()=>{
    const prisma:any=getPrisma();
    const delivery=await prisma.reportScheduleDelivery.findUnique({where:{id:deliveryId},include:{attempts:true,run:{include:{schedule:true}}}});
    if(!delivery||terminalDeliveryStatuses.has(delivery.status))return {state:delivery?.status??"MISSING",runId:delivery?.runId};

    const attempts=[...(delivery.attempts as any[])].sort((a:any,b:any)=>a.priority-b.priority);
    for(const attempt of attempts){
      if(!attempt.outboxMessageId)continue;
      const outbox=await prisma.guardianMessageOutbox.findUnique({where:{id:attempt.outboxMessageId}});
      if(!outbox)continue;
      if(outbox.relayStatus==="DELIVERED"||outbox.relayStatus==="READ"){
        await prisma.$transaction([
          prisma.reportScheduleAttempt.update({where:{id:attempt.id},data:{status:"DELIVERED",error:null}}),
          prisma.reportScheduleDelivery.update({where:{id:delivery.id},data:{status:"DELIVERED",completedAt:new Date()}})
        ]);
        await refreshRunStatus(delivery.runId);
        return {state:"DELIVERED",runId:delivery.runId};
      }
      if(outbox.relayStatus==="FAILED_PERMANENT"){
        if(attempt.status!=="FAILED_PERMANENT")await prisma.reportScheduleAttempt.update({where:{id:attempt.id},data:{status:"FAILED_PERMANENT",error:outbox.lastError??"FAILED_PERMANENT"}});
        continue;
      }
      if(outbox.status==="SENT"&&attempt.status!=="SENT")await prisma.reportScheduleAttempt.update({where:{id:attempt.id},data:{status:"SENT",error:null}});
      return {state:outbox.status==="SENT"?"SENT":"ACTIVE",runId:delivery.runId};
    }

    const routing=normalizeAutomationRouting(safeJson<Array<{channel:CommunicationAutomationChannel;priority:number;enabled?:boolean}>>(delivery.routingJson,[]));
    const attempted=new Set(attempts.map((row:any)=>row.channel));
    const student=await prisma.student.findUnique({where:{id:delivery.studentId}});
    if(!student||student.status!=="ACTIVE"||student.placeId!==delivery.run.placeId){
      await prisma.reportScheduleDelivery.update({where:{id:delivery.id},data:{status:"FAILED",completedAt:new Date()}});
      await refreshRunStatus(delivery.runId);
      return {state:"FAILED",reason:"STUDENT_NOT_AVAILABLE",runId:delivery.runId};
    }

    let renderedTitle=delivery.renderedTitle as string|null,renderedBody=delivery.renderedBody as string|null;
    if(!renderedBody){
      let report=reportCache?.get(student.id);
      if(!reportCache?.has(student.id)){report=await buildStudentReport(student.id,{from:delivery.run.periodFrom,to:delivery.run.periodTo});reportCache?.set(student.id,report);}
      if(!report){
        await prisma.reportScheduleDelivery.update({where:{id:delivery.id},data:{status:"FAILED",completedAt:new Date()}});
        await refreshRunStatus(delivery.runId);
        return {state:"FAILED",reason:"REPORT_NOT_AVAILABLE",runId:delivery.runId};
      }
      renderedTitle=`${delivery.run.schedule.name} — ${student.fullName}`;
      renderedBody=renderGuardianStudentReport(report);
      await prisma.reportScheduleDelivery.update({where:{id:delivery.id},data:{renderedTitle,renderedBody}});
    }

    for(const route of routing){
      if(attempted.has(route.channel))continue;
      if(!(await channelEnabled(route.channel))){
        await prisma.reportScheduleAttempt.create({data:{id:randomUUID(),deliveryId:delivery.id,channel:route.channel,priority:route.priority,status:"SKIPPED",error:"CHANNEL_DISABLED"}});
        attempted.add(route.channel);continue;
      }
      const recipient=destinationFor(student,delivery.recipientType as "GUARDIAN"|"STUDENT",route.channel);
      if(!recipient){
        await prisma.reportScheduleAttempt.create({data:{id:randomUUID(),deliveryId:delivery.id,channel:route.channel,priority:route.priority,status:"SKIPPED",error:"DESTINATION_MISSING"}});
        attempted.add(route.channel);continue;
      }
      const payload={scheduledReport:true,scheduleId:delivery.run.scheduleId,runId:delivery.runId,periodFrom:delivery.run.periodFrom,periodTo:delivery.run.periodTo};
      const fingerprint=messageFingerprint({deliveryId:delivery.id,channel:route.channel,destination:recipient.destination,title:renderedTitle,body:renderedBody,payload});
      const queued=await enqueueGuardianMessage({
        requestId:delivery.id,eventKey:`SCHEDULED_REPORT:${delivery.id}:${route.channel}`,requestFingerprint:fingerprint,
        studentId:student.id,createdByUserId:delivery.run.createdByUserId,channel:route.channel,messageType:"SCHEDULED_REPORT",
        recipientName:recipient.recipientName,destination:recipient.destination,title:renderedTitle,body:renderedBody!,payload
      });
      await prisma.reportScheduleAttempt.create({data:{id:randomUUID(),deliveryId:delivery.id,channel:route.channel,priority:route.priority,status:queued.row.status==="SENT"?"SENT":"QUEUED",outboxMessageId:queued.row.id}});
      return {state:"QUEUED",channel:route.channel,outboxMessageId:queued.row.id,runId:delivery.runId};
    }

    await prisma.reportScheduleDelivery.update({where:{id:delivery.id},data:{status:"FAILED",completedAt:new Date()}});
    await refreshRunStatus(delivery.runId);
    return {state:"FAILED",reason:"NO_ROUTABLE_CHANNEL",runId:delivery.runId};
  });
}

async function eligibleStudentIds(schedule:any){
  const prisma:any=getPrisma();
  if(schedule.audienceType==="SELECTED_STUDENTS"){
    if(!schedule.students?.length)return [];
    const ids=schedule.students.map((row:any)=>row.studentId);
    const rows=await prisma.student.findMany({where:{id:{in:ids},placeId:schedule.placeId,status:"ACTIVE"},select:{id:true}});
    return rows.map((row:any)=>row.id);
  }
  const rows=await prisma.student.findMany({where:{placeId:schedule.placeId,status:"ACTIVE"},select:{id:true},orderBy:{fullName:"asc"}});
  return rows.map((row:any)=>row.id);
}

async function createOrReplayRun(scheduleId:string,input:{runKey:string;runType:"SCHEDULED"|"MANUAL";dueAt:Date;actorId:string;processDeliveries?:boolean}){
  return serial.run(`scheduled-report-run:${input.runKey}`,async()=>{
    const prisma:any=getPrisma(),reportCache=new Map<string,any>();
    const existing=await prisma.reportScheduleRun.findUnique({where:{runKey:input.runKey},include:{deliveries:true}});
    if(existing){
      if(input.processDeliveries!==false){
        for(const delivery of existing.deliveries)await queueNextDeliveryChannel(delivery.id,reportCache);
        await refreshRunStatus(existing.id);
      }
      return {runId:existing.id,replayed:true,deliveries:existing.deliveries.length};
    }
    const schedule=await prisma.reportSchedule.findUnique({where:{id:scheduleId},include:{channels:true,students:true}});
    if(!schedule)throw new Error("REPORT_SCHEDULE_NOT_FOUND");
    if(!licensed())return {runId:null,replayed:false,deliveries:0,skipped:"FEATURE_NOT_LICENSED"};
    const routing=normalizeAutomationRouting(schedule.channels.map((row:any)=>({channel:row.channel as CommunicationAutomationChannel,priority:row.priority,enabled:row.enabled})));
    const studentIds=await eligibleStudentIds(schedule),period=reportPeriodForDue(input.dueAt,schedule.lookbackDays);
    const recipientTypes:Array<"GUARDIAN"|"STUDENT">=schedule.recipientType==="BOTH"?["GUARDIAN","STUDENT"]:[schedule.recipientType as "GUARDIAN"|"STUDENT"];
    const runId=randomUUID(),routingJson=JSON.stringify(routing);
    await prisma.$transaction(async(tx:any)=>{
      await tx.reportScheduleRun.create({data:{id:runId,runKey:input.runKey,scheduleId:schedule.id,placeId:schedule.placeId,runType:input.runType,dueAt:input.dueAt,periodFrom:period.from,periodTo:period.to,createdByUserId:input.actorId,status:studentIds.length?"ACTIVE":"EMPTY",...(studentIds.length?{}:{completedAt:new Date()})}});
      const deliveryRows=studentIds.flatMap((studentId:string)=>recipientTypes.map(recipientType=>({id:randomUUID(),runId,studentId,recipientType,routingJson,status:"ACTIVE"})));
      if(deliveryRows.length)await tx.reportScheduleDelivery.createMany({data:deliveryRows});
      if(input.runType==="SCHEDULED"){
        const nextRunAt=computeReportScheduleNextRunAt(schedule,new Date(input.dueAt.getTime()+60_000));
        await tx.reportSchedule.update({where:{id:schedule.id},data:{lastRunAt:input.dueAt,nextRunAt}});
      }
    });
    const deliveryCount=studentIds.length*recipientTypes.length;
    if(input.processDeliveries!==false&&deliveryCount){
      const deliveries=await prisma.reportScheduleDelivery.findMany({where:{runId},select:{id:true}});
      for(const delivery of deliveries)await queueNextDeliveryChannel(delivery.id,reportCache);
      await refreshRunStatus(runId);
    }
    return {runId,replayed:false,deliveries:deliveryCount};
  });
}

export async function runDueScheduledReports(now=new Date(),limit=25){
  if(!licensed())return {checked:0,created:0,replayed:0,skipped:"FEATURE_NOT_LICENSED"};
  const prisma:any=getPrisma(),schedules=await prisma.reportSchedule.findMany({where:{enabled:true,nextRunAt:{lte:now}},orderBy:{nextRunAt:"asc"},take:Math.max(1,Math.min(limit,100))});
  let created=0,replayed=0,deliveries=0;
  for(const schedule of schedules){
    const dueAt=new Date(schedule.nextRunAt),result=await createOrReplayRun(schedule.id,{runKey:`SCHEDULE:${schedule.id}:${dueAt.toISOString()}`,runType:"SCHEDULED",dueAt,actorId:schedule.createdByUserId});
    result.replayed?replayed++:created++;deliveries+=result.deliveries??0;
  }
  return {checked:schedules.length,created,replayed,deliveries};
}

export async function runReportScheduleNow(scheduleId:string,requestId:string,actorId:string,now=new Date(),options:{background?:boolean}={}){
  return createOrReplayRun(scheduleId,{runKey:`MANUAL:${scheduleId}:${requestId}`,runType:"MANUAL",dueAt:now,actorId,processDeliveries:options.background!==true});
}

export async function reconcileScheduledReportFallbacks(limit=200){
  const prisma:any=getPrisma(),take=Math.max(1,Math.min(limit,500)),freshTake=Math.max(1,Math.ceil(take*0.8));
  const fresh=await prisma.reportScheduleDelivery.findMany({where:{status:"ACTIVE",attempts:{none:{}}},orderBy:{createdAt:"desc"},take:freshTake});
  const remainder=take-fresh.length;
  const existing=remainder>0?await prisma.reportScheduleDelivery.findMany({where:{status:"ACTIVE",attempts:{some:{}}},orderBy:{updatedAt:"asc"},take:remainder}):[];
  const rows=[...fresh,...existing];
  let delivered=0,failed=0,advanced=0;const runIds=new Set<string>();
  for(const row of rows){
    runIds.add(row.runId);
    const result=await queueNextDeliveryChannel(row.id);
    if(result.state==="DELIVERED")delivered++;else if(result.state==="FAILED")failed++;else if(result.state==="QUEUED")advanced++;
  }
  for(const runId of runIds)await refreshRunStatus(runId);
  return {checked:rows.length,delivered,failed,advanced};
}
