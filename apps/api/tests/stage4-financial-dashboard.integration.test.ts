import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { closePrisma, getPrisma } from "../src/db.js";

const repoRoot=resolve(fileURLToPath(new URL("../../../",import.meta.url)));
const dir=mkdtempSync(join(tmpdir(),"tm-v2-stage4-"));
const dbPath=join(dir,"stage4.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});

const app=createApp({entitlement:{licenseId:"TM-STAGE4",deviceId:"DEV-STAGE4",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:100,graceStudentSlots:20,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true,finance:true,reports:true,messaging:true}}});

let ownerCookie="",place1="",place2="",ownerId="",shiftId="";
const studentIds:Record<string,string>={};
const auth=()=>({Cookie:ownerCookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};

async function createStudent(key:string,name:string){
  const response=await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:name}).expect(201);
  studentIds[key]=response.body.data.id;
}

async function createCharge(studentId:string,amountMinor:number,overdue=false){
  const prisma=getPrisma(),id=randomUUID();
  await prisma.billingCharge.create({data:{
    id,studentId,sourceType:"TEST",sourceKey:`stage4-${id}`,description:"Stage 4 dashboard due",amountMinor,
    dueDate:new Date(overdue?"2020-01-01T00:00:00.000Z":"2099-01-01T00:00:00.000Z"),
    graceDeadline:new Date(overdue?"2020-01-02T00:00:00.000Z":"2099-01-10T00:00:00.000Z"),
    status:"OPEN"
  }});
  return id;
}

async function postPayment(studentId:string,chargeId:string,amountMinor:number,receipt:string){
  const prisma=getPrisma(),paymentId=randomUUID();
  await prisma.payment.create({data:{
    id:paymentId,studentId,placeId:place1,shiftId,createdByUserId:ownerId,receiptNumber:receipt,
    amountMinor,currency:"EGP",paymentMethod:"CASH",status:"POSTED",idempotencyKey:`stage4-${paymentId}`,
    requestHash:"stage4-test",occurredAt:new Date("2026-09-14T10:00:00.000Z")
  }});
  await prisma.paymentAllocation.create({data:{id:randomUUID(),paymentId,chargeId,amountMinor,status:"ACTIVE"}});
}

describe("Stage 4 financial dashboard snapshot",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner@stage4.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner@stage4.local",password:"VeryStrong123"}).expect(200);
    ownerCookie=cookieOf(login);if(!ownerCookie)throw new Error("OWNER_COOKIE_MISSING");
    const p1=await request(app).post("/api/v1/places").set(auth()).send({name:"Stage4 Main"}).expect(201);place1=p1.body.data.id;
    const p2=await request(app).post("/api/v1/places").set(auth()).send({name:"Stage4 Other"}).expect(201);place2=p2.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place1}).expect(200);
    const prisma=getPrisma(),owner=await prisma.user.findUniqueOrThrow({where:{email:"owner@stage4.local"}});ownerId=owner.id;
    const shift=await prisma.workShift.findFirst({where:{userId:ownerId,placeId:place1,status:"OPEN"}})??await prisma.workShift.create({data:{id:randomUUID(),userId:ownerId,placeId:place1,status:"OPEN"}});
    shiftId=shift.id;

    await createStudent("paid","Paid Student");
    await createStudent("partial","Partial Student");
    await createStudent("unpaid","Unpaid Student");
    await createStudent("overdue","Overdue Student");
    await createStudent("nodues","No Dues Student");

    const paidCharge=await createCharge(studentIds.paid!,10000);
    await postPayment(studentIds.paid!,paidCharge,10000,"ST4-PAID");
    const partialCharge=await createCharge(studentIds.partial!,10000);
    await postPayment(studentIds.partial!,partialCharge,4000,"ST4-PARTIAL");
    await createCharge(studentIds.unpaid!,10000);
    await createCharge(studentIds.overdue!,10000,true);
  });

  it("1. classifies paid, partial, unpaid and overdue from the finance ledger with no-dues separate",async()=>{
    const response=await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place1}&previewLimit=2`).set(auth()).expect(200);
    const data=response.body.data;
    expect(data.totalActiveStudents).toBe(5);
    expect(data.classifiedStudents).toBe(4);
    expect(data.noDuesCount).toBe(1);
    expect(data.summary.PAID.count).toBe(1);
    expect(data.summary.PARTIALLY_PAID.count).toBe(1);
    expect(data.summary.UNPAID.count).toBe(1);
    expect(data.summary.OVERDUE.count).toBe(1);
    expect(data.totalOutstandingMinor).toBe(26000);
    expect(data.totalArrearsMinor).toBe(10000);
  });

  it("2. exposes limited previews and paged filtered details for clickable counts and Show more",async()=>{
    const snapshot=await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place1}&previewLimit=1`).set(auth()).expect(200);
    expect(snapshot.body.data.preview.PAID).toHaveLength(1);
    expect(snapshot.body.data.preview.PARTIALLY_PAID).toHaveLength(1);
    const filtered=await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place1}&status=PARTIALLY_PAID&limit=1&offset=0`).set(auth()).expect(200);
    expect(filtered.body.data.filtered).toMatchObject({status:"PARTIALLY_PAID",total:1,offset:0,limit:1});
    expect(filtered.body.data.filtered.rows[0]).toMatchObject({id:studentIds.partial,outstandingMinor:6000,allocatedMinor:4000});
  });

  it("3. financial status is not attendance-session based",async()=>{
    const prisma=getPrisma();
    const group=await prisma.studyGroup.create({data:{id:randomUUID(),name:"Stage4 Attendance Group",normalizedName:"stage4 attendance group",placeId:place1,capacity:20,scheduleMode:"FLEXIBLE"}});
    const session=await prisma.scheduledSession.create({data:{id:randomUUID(),groupId:group.id,placeId:place1,title:"Attendance only",scheduledStart:new Date("2026-09-14T12:00:00.000Z"),scheduledEnd:new Date("2026-09-14T13:00:00.000Z")}});
    await prisma.attendanceRecord.create({data:{id:randomUUID(),sessionId:session.id,studentId:studentIds.nodues!,status:"PRESENT",source:"MANUAL",occurredAt:new Date("2026-09-14T12:05:00.000Z")}});
    const response=await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place1}`).set(auth()).expect(200);
    expect(response.body.data.noDuesCount).toBe(1);
    expect(response.body.data.classifiedStudents).toBe(4);
  });

  it("4. snapshot is read-only and does not mutate charges, payments or allocations",async()=>{
    const prisma=getPrisma();
    const before={charges:await prisma.billingCharge.count(),payments:await prisma.payment.count(),allocations:await prisma.paymentAllocation.count(),transactions:await prisma.financeTransaction.count()};
    await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place1}&status=OVERDUE`).set(auth()).expect(200);
    const after={charges:await prisma.billingCharge.count(),payments:await prisma.payment.count(),allocations:await prisma.paymentAllocation.count(),transactions:await prisma.financeTransaction.count()};
    expect(after).toEqual(before);
  });

  it("5. BILLING_VIEW and accessible-place scope are enforced without REPORTS_VIEW",async()=>{
    await request(app).post("/api/v1/assistants").set(auth()).send({displayName:"Finance Viewer",email:"finance-viewer@stage4.local",temporaryPassword:"TempStrong123",placeIds:[place1],permissions:["BILLING_VIEW"]}).expect(201);
    const first=await request(app).post("/api/v1/auth/login").send({email:"finance-viewer@stage4.local",password:"TempStrong123"}).expect(200),firstCookie=cookieOf(first);
    await request(app).post("/api/v1/auth/change-password").set({Cookie:firstCookie}).send({currentPassword:"TempStrong123",newPassword:"NewStrong123"}).expect(200);
    const login=await request(app).post("/api/v1/auth/login").send({email:"finance-viewer@stage4.local",password:"NewStrong123"}).expect(200),assistantCookie=cookieOf(login);
    await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place1}`).set({Cookie:assistantCookie}).expect(200);
    await request(app).get(`/api/v1/billing/dashboard-snapshot?placeId=${place2}`).set({Cookie:assistantCookie}).expect(403);
  });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
