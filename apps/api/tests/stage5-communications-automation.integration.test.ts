import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { closePrisma, getPrisma } from "../src/db.js";
import { reconcileCommunicationAutomationFallbacks } from "../src/automations/communication-automation-service.js";
import { syncGuardianOutboxOnce } from "../src/messaging/relay-sync.js";

const repoRoot=resolve(fileURLToPath(new URL("../../../",import.meta.url)));
const dir=mkdtempSync(join(tmpdir(),"tm-v2-stage5-auto-")),dbPath=join(dir,"stage5.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});

const app=createApp({entitlement:{licenseId:"TM-STAGE5",deviceId:"DEV-STAGE5",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:100,graceStudentSlots:20,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true,finance:true,reports:true,messaging:true}}});
let cookie="",place1="",place2="",student="",group="",session="";
const auth=()=>({Cookie:cookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};
const routes=(first="WHATSAPP",second="SMS")=>[{channel:first,priority:1,enabled:true},{channel:second,priority:2,enabled:true},{channel:"EMAIL",priority:3,enabled:true}];

async function createRule(ruleType:"ABSENCE"|"OVERDUE"|"PAYMENT_CONFIRMATION",extra:any={}){
  const response=await request(app).post("/api/v1/communications/automation-rules").set(auth()).send({placeId:place1,ruleType,enabled:true,recipientType:"GUARDIAN",channels:routes(),...extra}).expect(201);
  return response.body.data;
}

describe("Stage 5 communications automation",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner@stage5.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner@stage5.local",password:"VeryStrong123"}).expect(200);cookie=cookieOf(login);if(!cookie)throw new Error("OWNER_COOKIE_MISSING");
    place1=(await request(app).post("/api/v1/places").set(auth()).send({name:"Stage5 Main"}).expect(201)).body.data.id;
    place2=(await request(app).post("/api/v1/places").set(auth()).send({name:"Stage5 Other"}).expect(201)).body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place1}).expect(200);
    student=(await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:"Automation Student",phone:"01099990000",guardianName:"Guardian",guardianPhone:"01011112222",guardianEmail:"guardian@stage5.local"}).expect(201)).body.data.id;
    await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[student]}).expect(200);
    group=(await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Automation Group",capacity:20}).expect(201)).body.data.id;
    await request(app).post(`/api/v1/groups/${group}/students/${student}`).set(auth()).expect(200);
    await getPrisma().groupMembershipPeriod.updateMany({where:{groupId:group,studentId:student},data:{enrolledAt:new Date("2026-09-01T00:00:00.000Z")}});
    session=(await request(app).post("/api/v1/scheduling/one-off").set(auth()).send({groupId:group,scheduledStart:"2026-09-13T18:00:00.000Z",scheduledEnd:"2026-09-13T19:00:00.000Z",title:"Automation Attendance"}).expect(201)).body.data.id;
    session=(await request(app).post(`/api/v1/scheduling/groups/${group}/start-attendance`).set(auth()).send({}).expect(201)).body.data.session.id;
  });

  it("1. migration seeds separate global channel settings and rules stay place-scoped",async()=>{
    const settings=await request(app).get("/api/v1/communications/channel-settings").set(auth()).expect(200);
    expect(settings.body.data.map((row:any)=>row.channel).sort()).toEqual(["EMAIL","SMS","WHATSAPP"]);
    await request(app).post("/api/v1/communications/automation-rules").set(auth()).send({placeId:place2,ruleType:"ABSENCE",enabled:true,recipientType:"GUARDIAN",channels:routes()}).expect(403);
  });

  it("2. closing attendance creates one absence dispatch and only the primary channel",async()=>{
    await createRule("ABSENCE");
    const closed=await request(app).post(`/api/v1/attendance/sessions/${session}/close`).set(auth()).expect(200);
    expect(closed.body.data.absentCreated).toBe(1);
    const prisma=getPrisma(),dispatches=await prisma.communicationAutomationDispatch.findMany({where:{ruleType:"ABSENCE"},include:{attempts:true}});
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]!.attempts).toHaveLength(1);
    expect(dispatches[0]!.attempts[0]!.channel).toBe("WHATSAPP");
    const outbox=await prisma.guardianMessageOutbox.findMany({where:{messageType:"AUTOMATION_ABSENCE"}});
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.channel).toBe("WHATSAPP");
    await request(app).post(`/api/v1/attendance/sessions/${session}/close`).set(auth()).expect(409);
    expect(await prisma.communicationAutomationDispatch.count({where:{ruleType:"ABSENCE"}})).toBe(1);
  });

  it("3. fallback waits for permanent failure and never fans out all channels",async()=>{
    const prisma=getPrisma(),dispatch=await prisma.communicationAutomationDispatch.findFirstOrThrow({where:{ruleType:"ABSENCE"},include:{attempts:true}});
    const first=dispatch.attempts[0]!;
    await prisma.guardianMessageOutbox.update({where:{id:first.outboxMessageId!},data:{status:"FAILED",relayStatus:"FAILED_PERMANENT",lastError:"TEST_PERMANENT"}});
    await reconcileCommunicationAutomationFallbacks();
    let attempts=await prisma.communicationAutomationAttempt.findMany({where:{dispatchId:dispatch.id},orderBy:{priority:"asc"}});
    expect(attempts.map(row=>row.channel)).toEqual(["WHATSAPP","SMS"]);
    expect(await prisma.guardianMessageOutbox.count({where:{messageType:"AUTOMATION_ABSENCE"}})).toBe(2);
    const sms=attempts.find(row=>row.channel==="SMS")!;
    await prisma.guardianMessageOutbox.update({where:{id:sms.outboxMessageId!},data:{status:"SENT",relayStatus:"SENT",sentAt:new Date()}});
    await reconcileCommunicationAutomationFallbacks();
    attempts=await prisma.communicationAutomationAttempt.findMany({where:{dispatchId:dispatch.id},orderBy:{priority:"asc"}});
    expect(attempts.map(row=>row.channel)).toEqual(["WHATSAPP","SMS"]);
  });

  it("4. payment confirmation is idempotent and student Email falls back to SMS without using guardian email",async()=>{
    await createRule("PAYMENT_CONFIRMATION",{recipientType:"STUDENT",channels:[{channel:"EMAIL",priority:1,enabled:true},{channel:"SMS",priority:2,enabled:true},{channel:"WHATSAPP",priority:3,enabled:true}]});
    const first=await request(app).post(`/api/v1/payments/students/${student}/collect`).set(auth()).send({amountMinor:5000,idempotencyKey:"stage5-payment-0001",note:"automation"}).expect(201);
    const paymentId=first.body.data.payment.id;
    const prisma=getPrisma(),dispatch=await prisma.communicationAutomationDispatch.findFirstOrThrow({where:{ruleType:"PAYMENT_CONFIRMATION",triggerRefId:paymentId},include:{attempts:true}});
    expect(dispatch.attempts.sort((a,b)=>a.priority-b.priority).map(row=>[row.channel,row.status])).toEqual([["EMAIL","SKIPPED"],["SMS","QUEUED"]]);
    const paymentOutbox=await prisma.guardianMessageOutbox.findMany({where:{messageType:"AUTOMATION_PAYMENT_CONFIRMATION"}});
    expect(paymentOutbox).toHaveLength(1);
    expect(paymentOutbox[0]!.channel).toBe("SMS");
    expect(paymentOutbox[0]!.destination).toBe("01099990000");
    const replay=await request(app).post(`/api/v1/payments/students/${student}/collect`).set(auth()).send({amountMinor:5000,idempotencyKey:"stage5-payment-0001",note:"automation"}).expect(200);
    expect(replay.body.data.replayed).toBe(true);
    expect(await prisma.communicationAutomationDispatch.count({where:{ruleType:"PAYMENT_CONFIRMATION",triggerRefId:paymentId}})).toBe(1);
  });

  it("5. overdue scan deduplicates an unchanged overdue state and creates a new dispatch only when state changes",async()=>{
    await createRule("OVERDUE",{channels:[{channel:"WHATSAPP",priority:1,enabled:true}]});
    const prisma=getPrisma(),charge1=randomUUID();
    await prisma.billingCharge.create({data:{id:charge1,studentId:student,sourceType:"TEST",sourceKey:`stage5-overdue-${charge1}`,description:"Overdue 1",amountMinor:10000,dueDate:new Date("2020-01-01T00:00:00.000Z"),graceDeadline:new Date("2020-01-02T00:00:00.000Z"),status:"OPEN"}});
    const first=await request(app).post("/api/v1/communications/automation/run-overdue").set(auth()).send({placeId:place1}).expect(200);
    expect(first.body.data.created).toBe(1);
    const second=await request(app).post("/api/v1/communications/automation/run-overdue").set(auth()).send({placeId:place1}).expect(200);
    expect(second.body.data.created).toBe(0);expect(second.body.data.replayed).toBe(1);
    const charge2=randomUUID();await prisma.billingCharge.create({data:{id:charge2,studentId:student,sourceType:"TEST",sourceKey:`stage5-overdue-${charge2}`,description:"Overdue 2",amountMinor:5000,dueDate:new Date("2020-01-01T00:00:00.000Z"),graceDeadline:new Date("2020-01-02T00:00:00.000Z"),status:"OPEN"}});
    const third=await request(app).post("/api/v1/communications/automation/run-overdue").set(auth()).send({placeId:place1}).expect(200);
    expect(third.body.data.created).toBe(1);
    expect(await prisma.communicationAutomationDispatch.count({where:{ruleType:"OVERDUE"}})).toBe(2);
  });

  it("6. automation log ties each dispatch to rule, channel attempts and student without changing the manual outbox contract",async()=>{
    const log=await request(app).get(`/api/v1/communications/automation-log?placeId=${place1}`).set(auth()).expect(200);
    expect(log.body.data.length).toBeGreaterThanOrEqual(4);
    expect(log.body.data.every((row:any)=>row.rule&&Array.isArray(row.attempts)&&row.student?.id===student)).toBe(true);
    const outbox=await request(app).get(`/api/v1/communications/outbox?placeId=${place1}`).set(auth()).expect(200);
    expect(outbox.body.data.some((row:any)=>String(row.messageType).startsWith("AUTOMATION_"))).toBe(true);
  });

  it("7. global sending switch pauses external relay without consuming or mutating queued messages",async()=>{
    const current=await request(app).get("/api/v1/communications/master-setting").set(auth()).expect(200);
    expect(current.body.data.id).toBe("MAIN");
    expect(current.body.data.enabled).toBe(true);

    const prisma=getPrisma();
    const queued=await prisma.guardianMessageOutbox.findFirst({where:{status:"PENDING"},orderBy:{createdAt:"asc"}});
    expect(queued).toBeTruthy();
    const beforeAttempts=queued!.attempts,beforeLockedAt=queued!.lockedAt,beforeStatus=queued!.status;

    const disabled=await request(app).put("/api/v1/communications/master-setting").set(auth()).send({enabled:false,expectedVersion:current.body.data.version}).expect(200);
    expect(disabled.body.data.enabled).toBe(false);

    const fetchSpy=vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("MASTER_SWITCH_SHOULD_BLOCK_FETCH"));
    try{
      const result=await syncGuardianOutboxOnce("https://relay.invalid",{payload:{} as any,signatureBase64:"x"} as any,20);
      expect(result.paused).toBe(true);
      expect(result.claimed).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();

      const after=await prisma.guardianMessageOutbox.findUniqueOrThrow({where:{id:queued!.id}});
      expect(after.status).toBe(beforeStatus);
      expect(after.attempts).toBe(beforeAttempts);
      expect(after.lockedAt).toEqual(beforeLockedAt);
    }finally{
      fetchSpy.mockRestore();
      await request(app).put("/api/v1/communications/master-setting").set(auth()).send({enabled:true,expectedVersion:disabled.body.data.version}).expect(200);
    }

    const restored=await request(app).get("/api/v1/communications/master-setting").set(auth()).expect(200);
    expect(restored.body.data.enabled).toBe(true);
  });
  it("8. BOTH recipient creates independent guardian and student dispatches and replays without duplicates",async()=>{
    const listed=await request(app).get(`/api/v1/communications/automation-rules?placeId=${place1}`).set(auth()).expect(200);
    const current=listed.body.data.find((row:any)=>row.ruleType==="PAYMENT_CONFIRMATION");expect(current).toBeTruthy();
    const updated=await request(app).patch(`/api/v1/communications/automation-rules/${current.id}`).set(auth()).send({expectedVersion:current.version,recipientType:"BOTH"}).expect(200);
    expect(updated.body.data.recipientType).toBe("BOTH");expect(updated.body.data.bothRecipients).toBeUndefined();
    const prisma=getPrisma(),stored=await prisma.communicationAutomationRule.findUniqueOrThrow({where:{id:current.id}});expect([stored.recipientType,stored.bothRecipients]).toEqual(["GUARDIAN",true]);
    const collected=await request(app).post(`/api/v1/payments/students/${student}/collect`).set(auth()).send({amountMinor:2500,idempotencyKey:"stage5-payment-both-0001",note:"both automation"}).expect(201);const paymentId=collected.body.data.payment.id;
    const dispatches=await prisma.communicationAutomationDispatch.findMany({where:{ruleType:"PAYMENT_CONFIRMATION",triggerRefId:paymentId},include:{attempts:true}});expect(dispatches.map(row=>row.recipientType).sort()).toEqual(["GUARDIAN","STUDENT"]);
    const guardian=dispatches.find(row=>row.recipientType==="GUARDIAN")!,studentDispatch=dispatches.find(row=>row.recipientType==="STUDENT")!;
    expect(guardian.attempts.sort((a,b)=>a.priority-b.priority).map(row=>[row.channel,row.status])).toEqual([["EMAIL","QUEUED"]]);expect(studentDispatch.attempts.sort((a,b)=>a.priority-b.priority).map(row=>[row.channel,row.status])).toEqual([["EMAIL","SKIPPED"],["SMS","QUEUED"]]);
    const guardianOutbox=await prisma.guardianMessageOutbox.findUniqueOrThrow({where:{id:guardian.attempts.find(row=>row.outboxMessageId)!.outboxMessageId!}}),studentOutbox=await prisma.guardianMessageOutbox.findUniqueOrThrow({where:{id:studentDispatch.attempts.find(row=>row.outboxMessageId)!.outboxMessageId!}});expect(guardianOutbox.destination).toBe("guardian@stage5.local");expect(studentOutbox.destination).toBe("01099990000");
    const replay=await request(app).post(`/api/v1/payments/students/${student}/collect`).set(auth()).send({amountMinor:2500,idempotencyKey:"stage5-payment-both-0001",note:"both automation"}).expect(200);expect(replay.body.data.replayed).toBe(true);expect(await prisma.communicationAutomationDispatch.count({where:{ruleType:"PAYMENT_CONFIRMATION",triggerRefId:paymentId}})).toBe(2);
  });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
