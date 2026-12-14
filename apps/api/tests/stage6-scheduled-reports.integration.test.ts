import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { closePrisma, getPrisma } from "../src/db.js";
import { reconcileScheduledReportFallbacks, runDueScheduledReports } from "../src/reports/scheduled-report-service.js";

const repoRoot=resolve(fileURLToPath(new URL("../../../",import.meta.url)));
const dir=mkdtempSync(join(tmpdir(),"tm-v2-stage6-reports-")),dbPath=join(dir,"stage6.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});

const app=createApp({entitlement:{licenseId:"TM-STAGE6",deviceId:"DEV-STAGE6",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:100,graceStudentSlots:20,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true,finance:true,reports:true,messaging:true}}});
let cookie="",place="",student1="",student2="",scheduleId="";
const auth=()=>({Cookie:cookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};
const routes=[{channel:"WHATSAPP",priority:1,enabled:true},{channel:"SMS",priority:2,enabled:true},{channel:"EMAIL",priority:3,enabled:true}];

describe("Stage 6 scheduled reports",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner@stage6.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner@stage6.local",password:"VeryStrong123"}).expect(200);cookie=cookieOf(login);
    place=(await request(app).post("/api/v1/places").set(auth()).send({name:"Stage6 Main"}).expect(201)).body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place}).expect(200);
    student1=(await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Report Student One",guardianName:"Guardian One",guardianPhone:"01010000001",guardianEmail:"one@stage6.local"}).expect(201)).body.data.id;
    student2=(await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Report Student Two",guardianName:"Guardian Two",guardianPhone:"01010000002",guardianEmail:"two@stage6.local"}).expect(201)).body.data.id;
  });

  it("1. creates a persisted schedule with separate audience and routing rows",async()=>{
    const created=await request(app).post("/api/v1/reports/schedules").set(auth()).send({placeId:place,name:"Weekly Progress",enabled:true,recurrence:"WEEKLY",localTimeMinutes:480,weekday:6,lookbackDays:7,audienceType:"ALL_ACTIVE_STUDENTS",studentIds:[],channels:routes}).expect(201);
    scheduleId=created.body.data.id;
    expect(created.body.data.channels.map((row:any)=>row.channel)).toEqual(["WHATSAPP","SMS","EMAIL"]);
    const listed=await request(app).get(`/api/v1/reports/schedules?placeId=${place}`).set(auth()).expect(200);
    expect(listed.body.data).toHaveLength(1);
    const prisma:any=getPrisma();
    expect(await prisma.reportSchedule.count()).toBe(1);
    expect(await prisma.reportScheduleChannel.count()).toBe(3);
  });

  it("2. manual run is idempotent and queues only the primary channel for each student",async()=>{
    const first=await request(app).post(`/api/v1/reports/schedules/${scheduleId}/run-now`).set(auth()).send({requestId:"stage6-manual-0001"}).expect(201);
    expect(first.body.data.deliveries).toBe(2);
    const replay=await request(app).post(`/api/v1/reports/schedules/${scheduleId}/run-now`).set(auth()).send({requestId:"stage6-manual-0001"}).expect(200);
    expect(replay.body.data.replayed).toBe(true);
    const prisma:any=getPrisma(),runs=await prisma.reportScheduleRun.findMany({where:{runType:"MANUAL"}});
    expect(runs).toHaveLength(1);
    const attempts=await prisma.reportScheduleAttempt.findMany({where:{delivery:{runId:runs[0].id}}});
    expect(attempts).toHaveLength(2);
    expect(attempts.every((row:any)=>row.channel==="WHATSAPP")).toBe(true);
    expect(await prisma.guardianMessageOutbox.count({where:{messageType:"SCHEDULED_REPORT"}})).toBe(2);
  });

  it("3. fallback advances only after permanent failure",async()=>{
    const prisma:any=getPrisma(),delivery=await prisma.reportScheduleDelivery.findFirstOrThrow({include:{attempts:true}});
    const first=delivery.attempts[0];
    await prisma.guardianMessageOutbox.update({where:{id:first.outboxMessageId},data:{status:"FAILED",relayStatus:"FAILED_PERMANENT",lastError:"TEST_PERMANENT"}});
    await reconcileScheduledReportFallbacks();
    const attempts=await prisma.reportScheduleAttempt.findMany({where:{deliveryId:delivery.id},orderBy:{priority:"asc"}});
    expect(attempts.map((row:any)=>row.channel)).toEqual(["WHATSAPP","SMS"]);
    const sms=attempts[1];
    await prisma.guardianMessageOutbox.update({where:{id:sms.outboxMessageId},data:{status:"SENT",relayStatus:"SENT",sentAt:new Date()}});
    await reconcileScheduledReportFallbacks();
    expect(await prisma.reportScheduleAttempt.count({where:{deliveryId:delivery.id}})).toBe(2);
  });

  it("4. due scheduler creates one deterministic run and advances nextRunAt",async()=>{
    const prisma:any=getPrisma(),due=new Date(Date.now()-60_000);
    await prisma.reportSchedule.update({where:{id:scheduleId},data:{nextRunAt:due}});
    const first=await runDueScheduledReports(new Date(),25);
    expect(first.created).toBe(1);
    const scheduledRuns=await prisma.reportScheduleRun.findMany({where:{runType:"SCHEDULED"}});
    expect(scheduledRuns).toHaveLength(1);
    const after=await prisma.reportSchedule.findUniqueOrThrow({where:{id:scheduleId}});
    expect(new Date(after.nextRunAt).getTime()).toBeGreaterThan(due.getTime());
    const second=await runDueScheduledReports(new Date(),25);
    expect(second.created).toBe(0);
    expect(await prisma.reportScheduleRun.count({where:{runType:"SCHEDULED"}})).toBe(1);
  });

  it("5. selected audience persists only chosen active students and run history exposes delivery attempts",async()=>{
    const current=(await request(app).get(`/api/v1/reports/schedules?placeId=${place}`).set(auth()).expect(200)).body.data[0];
    await request(app).patch(`/api/v1/reports/schedules/${scheduleId}`).set(auth()).send({expectedVersion:current.version,audienceType:"SELECTED_STUDENTS",studentIds:[student1]}).expect(200);
    const manual=await request(app).post(`/api/v1/reports/schedules/${scheduleId}/run-now`).set(auth()).send({requestId:"stage6-manual-0002"}).expect(201);
    const prisma:any=getPrisma(),run=await prisma.reportScheduleRun.findUniqueOrThrow({where:{id:manual.body.data.runId},include:{deliveries:true}});
    expect(run.deliveries.map((row:any)=>row.studentId)).toEqual([student1]);
    expect(run.deliveries.some((row:any)=>row.studentId===student2)).toBe(false);
    const history=await request(app).get(`/api/v1/reports/schedule-runs?placeId=${place}`).set(auth()).expect(200);
    expect(history.body.data.some((row:any)=>row.id===run.id&&row.deliveries[0]?.attempts?.length>=1)).toBe(true);
    const summary=await request(app).get(`/api/v1/reports/schedule-runs?placeId=${place}&summary=1&limit=10`).set(auth()).expect(200);
    const summaryRow=summary.body.data.find((row:any)=>row.id===run.id);
    expect(summaryRow).toBeTruthy();
    expect(summaryRow.deliveries).toBeUndefined();
    expect(summary.body.data.length).toBeLessThanOrEqual(10);
  });
  it("6. BOTH recipient creates independent guardian and student deliveries with safe fallback and replay",async()=>{
    const prisma:any=getPrisma();await prisma.student.update({where:{id:student1},data:{phone:"01020000001"}});
    const created=await request(app).post("/api/v1/reports/schedules").set(auth()).send({placeId:place,name:"Both Recipients",enabled:true,recurrence:"WEEKLY",localTimeMinutes:540,weekday:6,lookbackDays:7,recipientType:"BOTH",audienceType:"SELECTED_STUDENTS",studentIds:[student1],channels:[{channel:"EMAIL",priority:1,enabled:true},{channel:"SMS",priority:2,enabled:true},{channel:"WHATSAPP",priority:3,enabled:true}]}).expect(201);expect(created.body.data.recipientType).toBe("BOTH");
    const run=await request(app).post(`/api/v1/reports/schedules/${created.body.data.id}/run-now`).set(auth()).send({requestId:"stage6-both-0001"}).expect(201);expect(run.body.data.deliveries).toBe(2);const runId=run.body.data.runId;
    const deliveries=await prisma.reportScheduleDelivery.findMany({where:{runId},include:{attempts:true}});expect(deliveries.map((row:any)=>row.recipientType).sort()).toEqual(["GUARDIAN","STUDENT"]);
    const guardian=deliveries.find((row:any)=>row.recipientType==="GUARDIAN"),studentDelivery=deliveries.find((row:any)=>row.recipientType==="STUDENT");expect(guardian.attempts.map((row:any)=>[row.channel,row.status])).toEqual([["EMAIL","QUEUED"]]);expect(studentDelivery.attempts.sort((a:any,b:any)=>a.priority-b.priority).map((row:any)=>[row.channel,row.status])).toEqual([["EMAIL","SKIPPED"],["SMS","QUEUED"]]);
    const gOut=await prisma.guardianMessageOutbox.findUniqueOrThrow({where:{id:guardian.attempts.find((row:any)=>row.outboxMessageId).outboxMessageId}}),sOut=await prisma.guardianMessageOutbox.findUniqueOrThrow({where:{id:studentDelivery.attempts.find((row:any)=>row.outboxMessageId).outboxMessageId}});expect(gOut.destination).toBe("one@stage6.local");expect(sOut.destination).toBe("01020000001");
    await expect(prisma.reportScheduleDelivery.create({data:{id:"stage6-dup-both",runId,studentId:student1,recipientType:"GUARDIAN",routingJson:"[]",status:"ACTIVE"}})).rejects.toThrow();
    const replay=await request(app).post(`/api/v1/reports/schedules/${created.body.data.id}/run-now`).set(auth()).send({requestId:"stage6-both-0001"}).expect(200);expect(replay.body.data.replayed).toBe(true);expect(await prisma.reportScheduleDelivery.count({where:{runId}})).toBe(2);
  });

  it("7. background manual run persists immediately and worker advances it",async()=>{
    const prisma:any=getPrisma();
    const created=await request(app).post("/api/v1/reports/schedules").set(auth()).send({placeId:place,name:"Background Run",enabled:true,recurrence:"WEEKLY",localTimeMinutes:600,weekday:5,lookbackDays:7,recipientType:"BOTH",audienceType:"SELECTED_STUDENTS",studentIds:[student1],channels:[{channel:"EMAIL",priority:1,enabled:true},{channel:"SMS",priority:2,enabled:true}]}).expect(201);
    const outboxBefore=await prisma.guardianMessageOutbox.count();
    const manual=await request(app).post(`/api/v1/reports/schedules/${created.body.data.id}/run-now`).set(auth()).send({requestId:"stage6-background-0001",background:true}).expect(201);
    const runId=manual.body.data.runId;expect(manual.body.data.deliveries).toBe(2);
    const persisted=await prisma.reportScheduleDelivery.findMany({where:{runId},include:{attempts:true}});expect(persisted).toHaveLength(2);expect(persisted.every((row:any)=>row.status==="ACTIVE"&&row.attempts.length===0)).toBe(true);
    expect(await prisma.guardianMessageOutbox.count()).toBe(outboxBefore);
    const worker=await reconcileScheduledReportFallbacks(200);expect(worker.checked).toBeGreaterThan(0);
    expect(await prisma.reportScheduleAttempt.count({where:{delivery:{runId}}})).toBeGreaterThan(0);
  });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
