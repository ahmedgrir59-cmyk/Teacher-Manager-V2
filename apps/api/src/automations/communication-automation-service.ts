import { createHash, randomUUID } from "node:crypto";
import {
  KeyedSerialExecutor,
  automationMoney,
  defaultAutomationRuleTemplates,
  localInfo,
  normalizeAutomationRouting,
  renderAutomationTemplate,
  type CommunicationAutomationChannel,
  type CommunicationAutomationRecipientType,
  type CommunicationAutomationRuleType,
} from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { loadStudentFinancePosition } from "../finance/finance-service.js";
import { enqueueGuardianMessage, messageFingerprint } from "../messaging/outbox-service.js";
import { getRuntimeEntitlement } from "../runtime-entitlement.js";

type TriggerContext={
  ruleType:CommunicationAutomationRuleType;
  placeId:string;
  studentId:string;
  triggerRefId:string;
  triggerFingerprint:string;
  createdByUserId:string;
  variables:Record<string,string|number|null|undefined>;
  payload?:Record<string,unknown>;
};

const serial=new KeyedSerialExecutor();
const terminalDispatchStatuses=new Set(["DELIVERED","FAILED"]);

function licensed(ruleType:CommunicationAutomationRuleType){
  const entitlement=getRuntimeEntitlement();
  if(!entitlement)return true;
  if(entitlement.features.messaging!==true)return false;
  if(ruleType==="OVERDUE"&&entitlement.features.finance!==true)return false;
  return true;
}

function safeJson<T>(value:string,fallback:T):T{try{return JSON.parse(value) as T;}catch{return fallback;}}

function destinationFor(student:any,recipientType:CommunicationAutomationRecipientType,channel:CommunicationAutomationChannel){
  if(recipientType==="GUARDIAN"){
    if(channel==="EMAIL")return student.guardianEmail?{destination:student.guardianEmail,recipientName:student.guardianName??null}:null;
    return student.guardianPhone?{destination:student.guardianPhone,recipientName:student.guardianName??null}:null;
  }
  if(channel==="EMAIL")return null;
  return student.phone?{destination:student.phone,recipientName:student.fullName??null}:null;
}

async function channelEnabled(channel:CommunicationAutomationChannel){
  const row=await getPrisma().communicationChannelSetting.findUnique({where:{channel}});
  return row?.enabled===true;
}

async function queueNextChannel(dispatchId:string){
  return serial.run(`automation-dispatch:${dispatchId}`,async()=>{
    const prisma=getPrisma();
    const dispatch=await prisma.communicationAutomationDispatch.findUnique({where:{id:dispatchId},include:{attempts:true}});
    if(!dispatch||terminalDispatchStatuses.has(dispatch.status))return {state:dispatch?.status??"MISSING"};

    const attempts=[...dispatch.attempts].sort((a:any,b:any)=>a.priority-b.priority);
    for(const attempt of attempts){
      if(!attempt.outboxMessageId)continue;
      const outbox=await prisma.guardianMessageOutbox.findUnique({where:{id:attempt.outboxMessageId}});
      if(!outbox)continue;
      if(outbox.relayStatus==="DELIVERED"||outbox.relayStatus==="READ"){
        await prisma.$transaction([
          prisma.communicationAutomationAttempt.update({where:{id:attempt.id},data:{status:"DELIVERED",error:null}}),
          prisma.communicationAutomationDispatch.update({where:{id:dispatch.id},data:{status:"DELIVERED",completedAt:new Date()}})
        ]);
        return {state:"DELIVERED"};
      }
      if(outbox.relayStatus==="FAILED_PERMANENT"){
        if(attempt.status!=="FAILED_PERMANENT")await prisma.communicationAutomationAttempt.update({where:{id:attempt.id},data:{status:"FAILED_PERMANENT",error:outbox.lastError??"FAILED_PERMANENT"}});
        continue;
      }
      if(outbox.status==="SENT"&&attempt.status!=="SENT")await prisma.communicationAutomationAttempt.update({where:{id:attempt.id},data:{status:"SENT",error:null}});
      return {state:outbox.status==="SENT"?"SENT":"ACTIVE"};
    }

    const routing=normalizeAutomationRouting(safeJson<Array<{channel:CommunicationAutomationChannel;priority:number;enabled?:boolean}>>(dispatch.routingJson,[]));
    const attempted=new Set(attempts.map((row:any)=>row.channel));
    const student=await prisma.student.findUnique({where:{id:dispatch.studentId}});
    if(!student){
      await prisma.communicationAutomationDispatch.update({where:{id:dispatch.id},data:{status:"FAILED",completedAt:new Date()}});
      return {state:"FAILED",reason:"STUDENT_NOT_FOUND"};
    }

    for(const route of routing){
      if(attempted.has(route.channel))continue;
      if(!(await channelEnabled(route.channel))){
        await prisma.communicationAutomationAttempt.create({data:{id:randomUUID(),dispatchId:dispatch.id,channel:route.channel,priority:route.priority,status:"SKIPPED",error:"CHANNEL_DISABLED"}});
        attempted.add(route.channel);
        continue;
      }
      const recipient=destinationFor(student,dispatch.recipientType as CommunicationAutomationRecipientType,route.channel);
      if(!recipient){
        await prisma.communicationAutomationAttempt.create({data:{id:randomUUID(),dispatchId:dispatch.id,channel:route.channel,priority:route.priority,status:"SKIPPED",error:"DESTINATION_MISSING"}});
        attempted.add(route.channel);
        continue;
      }
      const payload=safeJson<Record<string,unknown>>(dispatch.payloadJson,{});
      const eventKey=`AUTOMATION:${dispatch.id}:${route.channel}`;
      const fingerprint=messageFingerprint({dispatchId:dispatch.id,channel:route.channel,destination:recipient.destination,title:dispatch.renderedTitle,body:dispatch.renderedBody,payload});
      const queued=await enqueueGuardianMessage({
        requestId:dispatch.id,eventKey,requestFingerprint:fingerprint,studentId:dispatch.studentId,createdByUserId:dispatch.createdByUserId,
        channel:route.channel,messageType:`AUTOMATION_${dispatch.ruleType}`,recipientName:recipient.recipientName,destination:recipient.destination,
        title:dispatch.renderedTitle,body:dispatch.renderedBody,payload
      });
      await prisma.communicationAutomationAttempt.create({data:{id:randomUUID(),dispatchId:dispatch.id,channel:route.channel,priority:route.priority,status:queued.row.status==="SENT"?"SENT":"QUEUED",outboxMessageId:queued.row.id}});
      return {state:"QUEUED",channel:route.channel,outboxMessageId:queued.row.id};
    }

    await prisma.communicationAutomationDispatch.update({where:{id:dispatch.id},data:{status:"FAILED",completedAt:new Date()}});
    return {state:"FAILED",reason:"NO_ROUTABLE_CHANNEL"};
  });
}

function actualRecipients(rule:any):Array<"GUARDIAN"|"STUDENT">{return rule.bothRecipients?["GUARDIAN","STUDENT"]:[rule.recipientType as "GUARDIAN"|"STUDENT"];}

async function trigger(input:TriggerContext){
  if(!licensed(input.ruleType))return {created:0,replayed:0,skipped:"FEATURE_NOT_LICENSED"};
  const prisma=getPrisma();
  const rule=await prisma.communicationAutomationRule.findUnique({where:{placeId_ruleType:{placeId:input.placeId,ruleType:input.ruleType}},include:{channels:true}});
  if(!rule||!rule.enabled)return {created:0,replayed:0,skipped:"RULE_DISABLED"};
  const routing=normalizeAutomationRouting(rule.channels.map((row:any)=>({channel:row.channel as CommunicationAutomationChannel,priority:row.priority,enabled:row.enabled})));
  if(!routing.length)return {created:0,replayed:0,skipped:"NO_CHANNELS"};
  const baseEventKey=`${rule.id}:${input.triggerRefId}:${input.triggerFingerprint}`;
  const title=rule.titleTemplate?renderAutomationTemplate(rule.titleTemplate,input.variables):null;
  const body=renderAutomationTemplate(rule.bodyTemplate,input.variables);
  const recipients=actualRecipients(rule),dispatchIds:string[]=[];
  let created=0,replayed=0;
  for(const recipientType of recipients){
    const eventKey=rule.bothRecipients?`${baseEventKey}:${recipientType}`:baseEventKey;
    let existing=await prisma.communicationAutomationDispatch.findUnique({where:{eventKey}});
    if(!existing&&rule.bothRecipients){const legacy=await prisma.communicationAutomationDispatch.findUnique({where:{eventKey:baseEventKey}});if(legacy?.recipientType===recipientType)existing=legacy;}
    if(!existing&&!rule.bothRecipients){const fromBoth=await prisma.communicationAutomationDispatch.findUnique({where:{eventKey:`${baseEventKey}:${recipientType}`}});if(fromBoth)existing=fromBoth;}
    if(existing){dispatchIds.push(existing.id);replayed++;await queueNextChannel(existing.id);continue;}
    const dispatch=await prisma.communicationAutomationDispatch.create({data:{
      id:randomUUID(),eventKey,ruleId:rule.id,ruleType:input.ruleType,placeId:input.placeId,studentId:input.studentId,triggerRefId:input.triggerRefId,
      triggerFingerprint:input.triggerFingerprint,recipientType,renderedTitle:title,renderedBody:body,payloadJson:JSON.stringify({automation:true,ruleType:input.ruleType,...(input.payload??{})}),
      routingJson:JSON.stringify(routing),createdByUserId:input.createdByUserId
    }});
    dispatchIds.push(dispatch.id);created++;await queueNextChannel(dispatch.id);
  }
  return {created,replayed,dispatchId:dispatchIds[0],dispatchIds};
}

export async function triggerAbsenceAutomation(input:{attendanceRecordId:string;studentId:string;sessionId:string;placeId:string;groupName:string;sessionDate:Date;actorId:string}){
  return trigger({ruleType:"ABSENCE",placeId:input.placeId,studentId:input.studentId,triggerRefId:input.attendanceRecordId,triggerFingerprint:messageFingerprint({attendanceRecordId:input.attendanceRecordId}),
    createdByUserId:input.actorId,variables:{studentName:(await getPrisma().student.findUnique({where:{id:input.studentId},select:{fullName:true}}))?.fullName??"",groupName:input.groupName,sessionDate:input.sessionDate.toLocaleString("ar-EG",{timeZone:"Africa/Cairo"})}});
}

export async function triggerPaymentConfirmationAutomation(input:{paymentId:string;studentId:string;placeId:string;actorId:string;amountMinor:number;receiptNumber:string}){
  const prisma=getPrisma(),student=await prisma.student.findUnique({where:{id:input.studentId},select:{fullName:true}});
  const position=await loadStudentFinancePosition(input.studentId);
  return trigger({ruleType:"PAYMENT_CONFIRMATION",placeId:input.placeId,studentId:input.studentId,triggerRefId:input.paymentId,triggerFingerprint:messageFingerprint({paymentId:input.paymentId}),
    createdByUserId:input.actorId,variables:{studentName:student?.fullName??"",amount:automationMoney(input.amountMinor),receiptNumber:input.receiptNumber,outstandingAmount:automationMoney(position.summary.outstandingMinor)}});
}

function overdueFingerprint(charges:any[]){
  return createHash("sha256").update(JSON.stringify(charges.map(row=>({id:row.id,remainingMinor:row.remainingMinor})).sort((a,b)=>a.id.localeCompare(b.id)))).digest("hex");
}

export async function runOverdueCommunicationAutomations(placeId?:string,actorId?:string){
  if(!licensed("OVERDUE"))return {rules:0,students:0,created:0,replayed:0,skipped:"FEATURE_NOT_LICENSED"};
  const prisma=getPrisma(),rules=await prisma.communicationAutomationRule.findMany({where:{ruleType:"OVERDUE",enabled:true,...(placeId?{placeId}:{})}});
  let students=0,created=0,replayed=0;
  const today=localInfo(new Date()).dateKey;
  for(const rule of rules){
    const rows=await prisma.student.findMany({where:{placeId:rule.placeId,status:"ACTIVE"},select:{id:true,fullName:true}});
    for(const student of rows){
      const position=await loadStudentFinancePosition(student.id);
      const overdue=position.charges.filter((charge:any)=>charge.status!=="CANCELLED"&&charge.remainingMinor>0&&new Date(charge.graceDeadline).toISOString().slice(0,10)<today);
      if(!overdue.length)continue;
      students++;
      const fingerprint=overdueFingerprint(overdue),overdueMinor=overdue.reduce((sum:number,row:any)=>sum+row.remainingMinor,0);
      const result=await trigger({ruleType:"OVERDUE",placeId:rule.placeId,studentId:student.id,triggerRefId:`OVERDUE:${student.id}`,triggerFingerprint:fingerprint,
        createdByUserId:actorId??rule.createdByUserId,variables:{studentName:student.fullName,overdueAmount:automationMoney(overdueMinor),outstandingAmount:automationMoney(position.summary.outstandingMinor)}});
      created+=result.created??0;replayed+=result.replayed??0;
    }
  }
  return {rules:rules.length,students,created,replayed};
}

export async function reconcileCommunicationAutomationFallbacks(limit=200){
  const prisma=getPrisma(),dispatches=await prisma.communicationAutomationDispatch.findMany({where:{status:"ACTIVE"},orderBy:{updatedAt:"asc"},take:Math.max(1,Math.min(limit,500))});
  let delivered=0,failed=0,advanced=0;
  for(const dispatch of dispatches){
    const result=await queueNextChannel(dispatch.id);
    if(result.state==="DELIVERED")delivered++;
    else if(result.state==="FAILED")failed++;
    else if(result.state==="QUEUED")advanced++;
  }
  return {checked:dispatches.length,delivered,failed,advanced};
}

export function automationDefaults(ruleType:CommunicationAutomationRuleType){return defaultAutomationRuleTemplates[ruleType];}
