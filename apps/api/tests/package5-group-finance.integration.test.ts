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
const dir=mkdtempSync(join(tmpdir(),"tm-v2-package5-group-finance-")),dbPath=join(dir,"package5-group-finance.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});
const app=createApp({entitlement:{licenseId:"TM-P5-GROUP",deviceId:"DEV-P5-GROUP",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:20,graceStudentSlots:5,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true,finance:true,reports:true,messaging:true}}});

let cookie="",place="",group="",studentA="",studentB="",plan500="",plan600="";
const auth=()=>({Cookie:cookie});
const cookieOf=(r:any)=>{const value=r.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};

describe("Package 5 group default fee and student-in-group override",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner-p5-group@test.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner-p5-group@test.local",password:"VeryStrong123"}).expect(200);cookie=cookieOf(login);
    const p=await request(app).post("/api/v1/places").set(auth()).send({name:"Package5 Center"}).expect(201);place=p.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place}).expect(200);
    const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:"Group Fee History",capacity:20}).expect(201);group=g.body.data.id;
    const a=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Student Default"}).expect(201);studentA=a.body.data.id;
    const b=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Student Override"}).expect(201);studentB=b.body.data.id;
    await request(app).post(`/api/v1/groups/${group}/students/${studentA}`).set(auth()).expect(200);
    await request(app).post(`/api/v1/groups/${group}/students/${studentB}`).set(auth()).expect(200);
    await getPrisma().groupMembershipPeriod.updateMany({where:{groupId:group},data:{enrolledAt:new Date("2026-09-01T00:00:00.000Z")}});
    const p500=await request(app).post("/api/v1/billing/plans").set(auth()).send({code:"GROUP-500",name:"Group 500",type:"MONTHLY",amountMinor:50000,monthlyDueDay:1,anchorDate:"2026-09-01"}).expect(201);plan500=p500.body.data.id;
    const p600=await request(app).post("/api/v1/billing/plans").set(auth()).send({code:"GROUP-600",name:"Group 600",type:"MONTHLY",amountMinor:60000,monthlyDueDay:1,anchorDate:"2026-10-01"}).expect(201);plan600=p600.body.data.id;
  });

  it("inherits group default, applies one-student override, and freezes September amounts",async()=>{
    await request(app).put(`/api/v1/billing/groups/${group}/default-plan`).set(auth()).send({planId:plan500,effectiveFrom:"2026-09-01"}).expect(200);
    await request(app).put(`/api/v1/billing/groups/${group}/students/${studentB}/fee-override`).set(auth()).send({amountMinor:40000,effectiveFrom:"2026-09-01",reason:"special September rate"}).expect(200);
    const generated=await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-09-30"}).expect(200);
    expect(generated.body.data.created).toBe(2);
    const charges=await getPrisma().billingCharge.findMany({where:{groupId:group},orderBy:{studentId:"asc"}});
    expect(charges.map(x=>x.amountMinor).sort((a,b)=>a-b)).toEqual([40000,50000]);
    expect(charges.every(x=>Boolean(x.groupBillingPolicyId))).toBe(true);
    expect(charges.filter(x=>x.studentId===studentB)[0]!.groupFeeOverrideId).toBeTruthy();
  });

  it("changes October default and override without rewriting September",async()=>{
    const snap1=await request(app).get(`/api/v1/billing/groups/${group}/snapshot`).set(auth()).expect(200);
    await request(app).put(`/api/v1/billing/groups/${group}/default-plan`).set(auth()).send({planId:plan600,effectiveFrom:"2026-10-01",expectedVersion:snap1.body.data.currentPolicy.version}).expect(200);
    const rowB=snap1.body.data.rows.find((x:any)=>x.student.id===studentB);
    await request(app).put(`/api/v1/billing/groups/${group}/students/${studentB}/fee-override`).set(auth()).send({amountMinor:45000,effectiveFrom:"2026-10-01",reason:"October negotiated rate",expectedVersion:rowB.override.version}).expect(200);
    const generated=await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-10-31"}).expect(200);
    expect(generated.body.data.created).toBe(2);
    const charges=await getPrisma().billingCharge.findMany({where:{groupId:group},orderBy:{dueDate:"asc"}});
    const september=charges.filter(x=>x.dueDate.toISOString().startsWith("2026-09"));
    const october=charges.filter(x=>x.dueDate.toISOString().startsWith("2026-10"));
    expect(september.map(x=>x.amountMinor).sort((a,b)=>a-b)).toEqual([40000,50000]);
    expect(october.map(x=>x.amountMinor).sort((a,b)=>a-b)).toEqual([45000,60000]);
  });

  it("clears the override for November so the student returns to the group default",async()=>{
    const snap=await request(app).get(`/api/v1/billing/groups/${group}/snapshot?asOf=2026-10-31`).set(auth()).expect(200);
    const rowB=snap.body.data.rows.find((x:any)=>x.student.id===studentB);
    await request(app).post(`/api/v1/billing/groups/${group}/students/${studentB}/fee-override/clear`).set(auth()).send({effectiveFrom:"2026-11-01",reason:"return to group default",expectedVersion:rowB.override.version}).expect(200);
    const generated=await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-11-30"}).expect(200);
    expect(generated.body.data.created).toBe(2);
    const november=await getPrisma().billingCharge.findMany({where:{groupId:group,dueDate:{gte:new Date("2026-11-01T00:00:00.000Z"),lt:new Date("2026-12-01T00:00:00.000Z")}}});
    expect(november.map(x=>x.amountMinor).sort((a,b)=>a-b)).toEqual([60000,60000]);
    expect(november.find(x=>x.studentId===studentB)!.groupFeeOverrideId).toBeNull();
  });

  it("exposes a group finance matrix snapshot and keeps fee history as a hard-delete blocker",async()=>{
    const snap=await request(app).get(`/api/v1/billing/groups/${group}/snapshot?asOf=2026-11-30`).set(auth()).expect(200);
    expect(snap.body.data.currentPolicy.plan.amountMinor).toBe(60000);
    expect(snap.body.data.asOf).toBe("2026-11-30");
    expect(snap.body.data.rows).toHaveLength(2);
    expect(snap.body.data.rows.find((x:any)=>x.student.id===studentA).requiredMinor).toBe(170000);
    expect(snap.body.data.rows.find((x:any)=>x.student.id===studentB).requiredMinor).toBe(145000);
    expect(snap.body.data.rows.find((x:any)=>x.student.id===studentB)).toMatchObject({feeSource:"GROUP_DEFAULT",override:null,currentFeeMinor:60000});
    const ws=await request(app).get(`/api/v1/groups/${group}/workspace`).set(auth()).expect(200);
    expect(ws.body.data.deletionSafety.counts.billingPolicies).toBeGreaterThan(0);
    expect(ws.body.data.deletionSafety.counts.feeOverrides).toBeGreaterThan(0);
  });
});


  it("distinguishes a group with no configured fee from a not-yet-due configured fee",async()=>{
    const emptyGroup=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:`No Fee Group ${Date.now()}`,capacity:10}).expect(201);
    const emptyStudent=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:`No Fee Student ${Date.now()}`}).expect(201);
    await request(app).post(`/api/v1/groups/${emptyGroup.body.data.id}/students/${emptyStudent.body.data.id}`).set(auth()).expect(200);
    const snapshot=await request(app).get(`/api/v1/billing/groups/${emptyGroup.body.data.id}/snapshot`).set(auth()).expect(200);
    expect(snapshot.body.data.rows).toHaveLength(1);
    expect(snapshot.body.data.rows[0]).toMatchObject({feeSource:"NONE",status:"NO_FEE",currentFeeMinor:null,requiredMinor:0,paidMinor:0,remainingMinor:0});
    expect(snapshot.body.data.summary.NO_FEE).toBe(1);
    expect(snapshot.body.data.summary.NOT_DUE).toBe(0);
  });

  it("replaces same-effective-date sensitive fee state without creating an invalid interval",async()=>{
    const first=await request(app).put(`/api/v1/billing/groups/${group}/students/${studentA}/fee-override`).set(auth()).send({amountMinor:31000,effectiveFrom:"2027-02-01",reason:"same day first price"}).expect(200);
    const second=await request(app).put(`/api/v1/billing/groups/${group}/students/${studentA}/fee-override`).set(auth()).send({amountMinor:29000,effectiveFrom:"2027-02-01",reason:"same day corrected price",expectedVersion:first.body.data.version}).expect(200);
    expect(second.body.data).toMatchObject({kind:"SPECIAL_PRICE",amountMinor:29000,effectiveTo:null});
    const exempt=await request(app).put(`/api/v1/billing/groups/${group}/students/${studentA}/fee-exemption`).set(auth()).send({effectiveFrom:"2027-02-01",reason:"same day exemption",expectedVersion:second.body.data.version}).expect(200);
    expect(exempt.body.data).toMatchObject({kind:"EXEMPT",amountMinor:0,effectiveTo:null});
    await request(app).post(`/api/v1/billing/groups/${group}/students/${studentA}/fee-override/clear`).set(auth()).send({effectiveFrom:"2027-02-01",reason:"same day return to default",expectedVersion:exempt.body.data.version}).expect(200);
    const rows=await getPrisma().groupStudentFeeOverride.findMany({where:{groupId:group,studentId:studentA}});
    expect(rows.some(row=>Boolean(row.effectiveTo)&&row.effectiveTo!.getTime()<row.effectiveFrom.getTime())).toBe(false);
  });

  it("collects cash for one group without allocating it to an older charge from another group",async()=>{
    const other=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:"Other Finance Group",capacity:20}).expect(201),otherGroup=other.body.data.id;
    await request(app).post(`/api/v1/groups/${otherGroup}/students/${studentA}`).set(auth()).expect(200);
    const prisma=getPrisma(),otherCharge=randomUUID(),targetCharge=randomUUID();
    await prisma.billingCharge.create({data:{id:otherCharge,studentId:studentA,groupId:otherGroup,sourceType:"TEST",sourceKey:`batchB-other-${otherCharge}`,description:"Older other-group due",amountMinor:1200,dueDate:new Date("2025-01-01T00:00:00.000Z"),graceDeadline:new Date("2025-01-01T00:00:00.000Z"),status:"OPEN"}});
    await prisma.billingCharge.create({data:{id:targetCharge,studentId:studentA,groupId:group,sourceType:"TEST",sourceKey:`batchB-target-${targetCharge}`,description:"Target-group due",amountMinor:1200,dueDate:new Date("2026-01-01T00:00:00.000Z"),graceDeadline:new Date("2026-01-01T00:00:00.000Z"),status:"OPEN"}});
    const collected=await request(app).post(`/api/v1/payments/groups/${group}/students/${studentA}/collect`).set(auth()).send({amountMinor:1200,idempotencyKey:"batchB-group-pay-0001",note:"target group only"}).expect(201);
    expect(collected.body.data.payment.receiptNumber).toMatch(/^RCP-\d{8}$/);expect(collected.body.data.groupOutstandingMinorAfter).toBe(collected.body.data.groupOutstandingMinorBefore-1200);
    const allocations=await prisma.paymentAllocation.findMany({where:{paymentId:collected.body.data.payment.id},include:{charge:true}});
    expect(allocations).toHaveLength(1);expect(allocations[0]!.charge.groupId).toBe(group);expect(allocations[0]!.chargeId).toBe(targetCharge);
    expect(await prisma.paymentAllocation.count({where:{paymentId:collected.body.data.payment.id,chargeId:otherCharge}})).toBe(0);
    await request(app).post(`/api/v1/payments/groups/${group}/students/${studentA}/collect`).set(auth()).send({amountMinor:99999999,idempotencyKey:"batchB-group-pay-too-high",note:"must not spill"}).expect(409);
  });



  it("atomically configures and exposes a future group fee without orphan plans",async()=>{
    const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:`Future Fee Group ${Date.now()}`,capacity:10}).expect(201),groupId=g.body.data.id;
    const s=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:`Future Fee Student ${Date.now()}`}).expect(201);
    await request(app).post(`/api/v1/groups/${groupId}/students/${s.body.data.id}`).set(auth()).expect(200);
    const prisma=getPrisma(),before=await prisma.billingPlan.count();
    const configured=await request(app).put(`/api/v1/billing/groups/${groupId}/default-plan/configure`).set(auth()).send({plan:{name:"Future Group 300",type:"MONTHLY",amountMinor:30000,currency:"EGP",monthlyDueDay:1,anchorDate:"2026-10-01",gracePeriodDays:5},effectiveFrom:"2026-10-01"}).expect(200);
    expect(await prisma.billingPlan.count()).toBe(before+1);
    const pre=await request(app).get(`/api/v1/billing/groups/${groupId}/snapshot?asOf=2026-09-16`).set(auth()).expect(200);
    expect(pre.body.data.currentPolicy).toBeNull();
    expect(pre.body.data.scheduledPolicy).toMatchObject({effectiveFrom:"2026-10-01",plan:{amountMinor:30000,type:"MONTHLY"}});
    const beforeInvalid=await prisma.billingPlan.count();
    await request(app).put(`/api/v1/billing/groups/${groupId}/default-plan/configure`).set(auth()).send({plan:{name:"Invalid Earlier 350",type:"MONTHLY",amountMinor:35000,currency:"EGP",monthlyDueDay:1,anchorDate:"2026-09-15",gracePeriodDays:5},effectiveFrom:"2026-09-15",expectedVersion:configured.body.data.version}).expect(409);
    expect(await prisma.billingPlan.count()).toBe(beforeInvalid);
    const corrected=await request(app).put(`/api/v1/billing/groups/${groupId}/default-plan/configure`).set(auth()).send({plan:{name:"Future Group 350",type:"MONTHLY",amountMinor:35000,currency:"EGP",monthlyDueDay:1,anchorDate:"2026-10-01",gracePeriodDays:5},effectiveFrom:"2026-10-01",expectedVersion:configured.body.data.version}).expect(200);
    expect(corrected.body.data.id).toBe(configured.body.data.id);
    const active=await request(app).get(`/api/v1/billing/groups/${groupId}/snapshot?asOf=2026-10-01`).set(auth()).expect(200);
    expect(active.body.data.currentPolicy.plan.amountMinor).toBe(35000);
  });

  it("separates the current billing cycle from cumulative group finance history",async()=>{
    const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:`Current Cycle Group ${Date.now()}`,capacity:10}).expect(201),groupId=g.body.data.id;
    const s=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:`Current Cycle Student ${Date.now()}`}).expect(201),studentId=s.body.data.id;
    await request(app).post(`/api/v1/groups/${groupId}/students/${studentId}`).set(auth()).expect(200);
    await getPrisma().groupMembershipPeriod.updateMany({where:{groupId,studentId},data:{enrolledAt:new Date("2026-09-01T00:00:00.000Z")}});
    await request(app).put(`/api/v1/billing/groups/${groupId}/default-plan/configure`).set(auth()).send({plan:{name:"Current Cycle 300",type:"MONTHLY",amountMinor:30000,currency:"EGP",monthlyDueDay:25,anchorDate:"2026-09-25",gracePeriodDays:0},effectiveFrom:"2026-09-01"}).expect(200);

    const beforeDue=await request(app).get(`/api/v1/billing/groups/${groupId}/snapshot?asOf=2026-09-10`).set(auth()).expect(200);
    const beforeRow=beforeDue.body.data.rows[0];
    expect(beforeRow.requiredMinor).toBe(0);
    expect(beforeRow.currentCycle).toMatchObject({periodKey:"MONTHLY:2026-09",dueDate:"2026-09-25",requiredMinor:30000,paidMinor:0,remainingMinor:30000,overdueMinor:0,status:"NOT_DUE"});
    expect(beforeDue.body.data.currentSummary).toMatchObject({PAID:0,PARTIALLY_PAID:0,UNPAID:0,NOT_DUE:1});

    await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-09-30"}).expect(200);
    const september=await request(app).get(`/api/v1/billing/groups/${groupId}/snapshot?asOf=2026-09-30`).set(auth()).expect(200);
    const septemberRow=september.body.data.rows[0];
    expect(septemberRow.requiredMinor).toBe(30000);
    expect(septemberRow.currentCycle).toMatchObject({periodKey:"MONTHLY:2026-09",requiredMinor:30000,paidMinor:0,remainingMinor:30000,overdueMinor:30000,status:"UNPAID"});
    expect(september.body.data.currentSummary).toMatchObject({UNPAID:1,NOT_DUE:0});

    await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-10-31"}).expect(200);
    const october=await request(app).get(`/api/v1/billing/groups/${groupId}/snapshot?asOf=2026-10-31`).set(auth()).expect(200);
    const octoberRow=october.body.data.rows[0];
    expect(octoberRow.requiredMinor).toBe(60000);
    expect(octoberRow.remainingMinor).toBe(60000);
    expect(octoberRow.status).toBe("OVERDUE");
    expect(octoberRow.currentCycle).toMatchObject({periodKey:"MONTHLY:2026-10",dueDate:"2026-10-25",requiredMinor:30000,paidMinor:0,remainingMinor:30000,overdueMinor:30000,status:"UNPAID"});
    expect(october.body.data.currentSummary).toMatchObject({UNPAID:1,NOT_DUE:0});
  });

  it("recognizes legacy YYYY-MM period keys in the current billing cycle",async()=>{
    const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:`Legacy Cycle Group ${Date.now()}`,capacity:10}).expect(201),groupId=g.body.data.id;
    const s=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:`Legacy Cycle Student ${Date.now()}`}).expect(201),studentId=s.body.data.id;
    await request(app).post(`/api/v1/groups/${groupId}/students/${studentId}`).set(auth()).expect(200);
    await getPrisma().groupMembershipPeriod.updateMany({where:{groupId,studentId},data:{enrolledAt:new Date("2026-09-01T00:00:00.000Z")}});
    await request(app).put(`/api/v1/billing/groups/${groupId}/default-plan/configure`).set(auth()).send({plan:{name:"Legacy Cycle 300",type:"MONTHLY",amountMinor:30000,currency:"EGP",monthlyDueDay:25,anchorDate:"2026-09-25",gracePeriodDays:0},effectiveFrom:"2026-09-01"}).expect(200);
    await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-09-30"}).expect(200);
    const charge=await getPrisma().billingCharge.findFirstOrThrow({where:{groupId,studentId,periodKey:"MONTHLY:2026-09"}});
    await getPrisma().billingCharge.update({where:{id:charge.id},data:{periodKey:"2026-09",amountMinor:12345}});
    const snapshot=await request(app).get(`/api/v1/billing/groups/${groupId}/snapshot?asOf=2026-09-30`).set(auth()).expect(200);
    const row=snapshot.body.data.rows[0];
    expect(row.requiredMinor).toBe(12345);
    expect(row.currentCycle).toMatchObject({periodKey:"MONTHLY:2026-09",requiredMinor:12345,paidMinor:0,remainingMinor:12345,status:"UNPAID"});
  });

  it("supports partial multi-charge allocation, unapplied credit, stable unique receipts, replay, and payment immutability",async()=>{
    const created=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:`Ledger Student ${Date.now()}`}).expect(201),studentId=created.body.data.id;
    const prisma=getPrisma(),charge1=randomUUID(),charge2=randomUUID();
    await prisma.billingCharge.createMany({data:[
      {id:charge1,studentId,sourceType:"TEST",sourceKey:`ledger-charge-1-${charge1}`,description:"Ledger due 1",amountMinor:1000,dueDate:new Date("2026-01-01T00:00:00.000Z"),graceDeadline:new Date("2026-01-01T00:00:00.000Z"),status:"OPEN"},
      {id:charge2,studentId,sourceType:"TEST",sourceKey:`ledger-charge-2-${charge2}`,description:"Ledger due 2",amountMinor:1500,dueDate:new Date("2026-02-01T00:00:00.000Z"),graceDeadline:new Date("2026-02-01T00:00:00.000Z"),status:"OPEN"}
    ]});
    const first=await request(app).post(`/api/v1/payments/students/${studentId}/collect`).set(auth()).send({amountMinor:1200,idempotencyKey:"ledger-partial-0001",note:"partial across dues"}).expect(201);
    const firstPayment=first.body.data.payment;expect(firstPayment.receiptNumber).toMatch(/^RCP-\d{8}$/);expect(first.body.data.summary).toMatchObject({outstandingMinor:1300,unappliedCreditMinor:0});
    const firstAlloc=await prisma.paymentAllocation.findMany({where:{paymentId:firstPayment.id}}),firstByCharge=new Map(firstAlloc.map((row:any)=>[row.chargeId,row.amountMinor]));expect(firstByCharge.get(charge1)).toBe(1000);expect(firstByCharge.get(charge2)).toBe(200);
    const second=await request(app).post(`/api/v1/payments/students/${studentId}/collect`).set(auth()).send({amountMinor:2000,idempotencyKey:"ledger-overpay-0001",note:"finish dues and leave credit"}).expect(201);
    const secondPayment=second.body.data.payment;expect(secondPayment.receiptNumber).toMatch(/^RCP-\d{8}$/);expect(secondPayment.receiptNumber).not.toBe(firstPayment.receiptNumber);expect(second.body.data.summary).toMatchObject({outstandingMinor:0,unappliedCreditMinor:700});
    const secondAlloc=await prisma.paymentAllocation.findMany({where:{paymentId:secondPayment.id,status:"ACTIVE"}});expect(secondAlloc.reduce((sum:number,row:any)=>sum+row.amountMinor,0)).toBe(1300);
    const replay=await request(app).post(`/api/v1/payments/students/${studentId}/collect`).set(auth()).send({amountMinor:2000,idempotencyKey:"ledger-overpay-0001",note:"finish dues and leave credit"}).expect(200);expect(replay.body.data.replayed).toBe(true);expect(replay.body.data.payment.id).toBe(secondPayment.id);expect(replay.body.data.payment.receiptNumber).toBe(secondPayment.receiptNumber);
    const blocked=await request(app).post(`/api/v1/payments/${secondPayment.id}/reverse`).set(auth()).send({reason:"ledger acceptance reversal",idempotencyKey:"ledger-reverse-0001"}).expect(409);expect(blocked.body.error.code).toBe("PAYMENT_IMMUTABLE");
    const account=await request(app).get(`/api/v1/payments/students/${studentId}/account`).set(auth()).expect(200);expect(account.body.data.summary).toMatchObject({outstandingMinor:0,unappliedCreditMinor:700});
    const persisted=await prisma.payment.findUniqueOrThrow({where:{id:secondPayment.id},include:{allocations:true}});expect(persisted.status).toBe("POSTED");expect(persisted.amountMinor).toBe(2000);expect(persisted.receiptNumber).toBe(secondPayment.receiptNumber);expect(persisted.allocations.length).toBeGreaterThan(0);expect(persisted.allocations.every((row:any)=>row.status==="ACTIVE"&&!row.voidedAt)).toBe(true);
  });

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
