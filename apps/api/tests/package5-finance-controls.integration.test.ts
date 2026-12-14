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
const dir=mkdtempSync(join(tmpdir(),"tm-v2-package5-controls-"));
const dbPath=join(dir,"package5-controls.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});

const app=createApp({entitlement:{licenseId:"TM-P5-CONTROLS",deviceId:"DEV-P5-CONTROLS",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:100,graceStudentSlots:20,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true,finance:true,reports:true,messaging:true}}});

let ownerCookie="",assistantCookie="",place="",student="",group="",assistantId="",assistantShift1="",assistantShift2="",assistantShift3="",payment1="",payment2="";
const auth=(cookie=ownerCookie)=>({Cookie:cookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};

describe("Package 5 Batch A finance controls and shift accountability",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner-p5-controls@test.local",password:"VeryStrong123"}).expect(201);
    const ownerLogin=await request(app).post("/api/v1/auth/login").send({email:"owner-p5-controls@test.local",password:"VeryStrong123"}).expect(200);
    ownerCookie=cookieOf(ownerLogin);expect(ownerCookie).toBeTruthy();

    const p=await request(app).post("/api/v1/places").set(auth()).send({name:"Package5 Controls Center"}).expect(201);place=p.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place}).expect(200);

    const s=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Finance Controls Student",guardianName:"Guardian",guardianPhone:"01012345678"}).expect(201);student=s.body.data.id;
    const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:"Finance Controls Group",capacity:20}).expect(201);group=g.body.data.id;
    await request(app).post(`/api/v1/groups/${group}/students/${student}`).set(auth()).expect(200);
    await getPrisma().groupMembershipPeriod.updateMany({where:{groupId:group,studentId:student},data:{enrolledAt:new Date("2026-09-01T00:00:00.000Z")}});

    const plan=await request(app).post("/api/v1/billing/plans").set(auth()).send({code:"P5-CONTROLS-300",name:"رسوم شهرية 300",type:"MONTHLY",amountMinor:30000,monthlyDueDay:1,anchorDate:"2026-09-01"}).expect(201);
    await request(app).put(`/api/v1/billing/groups/${group}/default-plan`).set(auth()).send({planId:plan.body.data.id,effectiveFrom:"2026-09-01"}).expect(200);
    const generation=await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-09-30",includePerSession:true}).expect(200);
    expect(generation.body.data.created).toBeGreaterThanOrEqual(1);

    const assistant=await request(app).post("/api/v1/assistants").set(auth()).send({
      displayName:"Finance Assistant",email:"finance-assistant@test.local",temporaryPassword:"TempStrong123",
      placeIds:[place],permissions:["BILLING_VIEW","PAYMENTS_VIEW","PAYMENTS_COLLECT"]
    }).expect(201);
    assistantId=assistant.body.data.id;

    const firstLogin=await request(app).post("/api/v1/auth/login").send({email:"finance-assistant@test.local",password:"TempStrong123"}).expect(200);
    const firstCookie=cookieOf(firstLogin);
    await request(app).post("/api/v1/auth/change-password").set(auth(firstCookie)).send({currentPassword:"TempStrong123",newPassword:"NewStrong123"}).expect(200);
    const secondLogin=await request(app).post("/api/v1/auth/login").send({email:"finance-assistant@test.local",password:"NewStrong123"}).expect(200);
    assistantCookie=cookieOf(secondLogin);expect(assistantCookie).toBeTruthy();
    const ctx=await request(app).get("/api/v1/auth/operational-context").set(auth(assistantCookie)).expect(200);
    assistantShift1=ctx.body.data.currentShift.id;expect(ctx.body.data.activePlaceId).toBe(place);
  });

  it("separates collect permission from special-price and exemption permissions",async()=>{
    await request(app).put(`/api/v1/billing/groups/${group}/students/${student}/fee-override`).set(auth(assistantCookie)).send({amountMinor:25000,effectiveFrom:"2026-10-01",reason:"special price not yet allowed"}).expect(403);
    await request(app).put(`/api/v1/billing/groups/${group}/students/${student}/fee-exemption`).set(auth(assistantCookie)).send({effectiveFrom:"2026-11-01",reason:"exemption not yet allowed"}).expect(403);

    const c1=await request(app).post(`/api/v1/payments/students/${student}/collect`).set(auth(assistantCookie)).send({amountMinor:10000,idempotencyKey:"p5-controls-pay-0001",note:"first partial"}).expect(201);
    const c2=await request(app).post(`/api/v1/payments/students/${student}/collect`).set(auth(assistantCookie)).send({amountMinor:5000,idempotencyKey:"p5-controls-pay-0002",note:"second partial"}).expect(201);
    payment1=c1.body.data.payment.id;payment2=c2.body.data.payment.id;
    expect(c1.body.data.payment.receiptNumber).toMatch(/^RCP-\d{8}$/);
    expect(c2.body.data.payment.receiptNumber).toMatch(/^RCP-\d{8}$/);
    expect(c1.body.data.payment.receiptNumber).not.toBe(c2.body.data.payment.receiptNumber);
    expect(c1.body.data.payment.shiftId).toBe(assistantShift1);
    expect(c2.body.data.payment.shiftId).toBe(assistantShift1);
  });

  it("records special price, exemption and return-to-default as immutable shift-linked history",async()=>{
    await request(app).patch(`/api/v1/assistants/${assistantId}`).set(auth()).send({permissions:["BILLING_VIEW","BILLING_MANAGE","PAYMENTS_VIEW","PAYMENTS_COLLECT","BILLING_SPECIAL_PRICE","BILLING_EXEMPT"]}).expect(200);

    await request(app).put(`/api/v1/billing/groups/${group}/students/${student}/fee-override`).set(auth(assistantCookie)).send({amountMinor:25000,effectiveFrom:"2026-10-01",reason:"agreed special price"}).expect(200);
    await request(app).put(`/api/v1/billing/groups/${group}/students/${student}/fee-exemption`).set(auth(assistantCookie)).send({effectiveFrom:"2026-11-01",reason:"temporary exemption"}).expect(200);
    const exemptGeneration=await request(app).post("/api/v1/billing/generate").set(auth()).send({placeId:place,asOf:"2026-11-30",includePerSession:true}).expect(200);
    expect(exemptGeneration.body.data.exempted).toBeGreaterThanOrEqual(1);
    expect(await getPrisma().billingCharge.count({where:{studentId:student,groupId:group,periodKey:"2026-11"}})).toBe(0);
    await request(app).post(`/api/v1/billing/groups/${group}/students/${student}/fee-override/clear`).set(auth(assistantCookie)).send({effectiveFrom:"2026-12-01",reason:"return to group price"}).expect(200);

    const history=await getPrisma().groupStudentFeeOverride.findMany({where:{groupId:group,studentId:student},orderBy:{createdAt:"asc"}});
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({kind:"SPECIAL_PRICE",amountMinor:25000,createdByUserId:assistantId,createdShiftId:assistantShift1,endedByUserId:assistantId,endedShiftId:assistantShift1});
    expect(history[1]).toMatchObject({kind:"EXEMPT",amountMinor:0,createdByUserId:assistantId,createdShiftId:assistantShift1,endedByUserId:assistantId,endedShiftId:assistantShift1});
    expect(history.every(row=>Boolean(row.endedReason))).toBe(true);

    const actions=await getPrisma().financeActionEvent.findMany({where:{shiftId:assistantShift1},orderBy:{occurredAt:"asc"}});
    expect(actions).toHaveLength(3);
    expect(actions.map(row=>row.actionType)).toEqual(["SPECIAL_PRICE_SET","EXEMPTION_SET","RETURN_TO_GROUP_DEFAULT"]);
    expect(actions.every(row=>row.createdByUserId===assistantId)).toBe(true);
  });

  it("summarizes shift cash separately from sensitive finance actions and settles a cash difference",async()=>{
    const summary=await request(app).get(`/api/v1/auth/shifts/${assistantShift1}/financial-summary`).set(auth(assistantCookie)).expect(200);
    expect(summary.body.data.summary).toMatchObject({grossCollectionsMinor:15000,reversalsMinor:0,netCashMinor:15000,collectionCount:2,reversalCount:0});
    expect(summary.body.data.sensitiveActions).toHaveLength(3);
    expect(summary.body.data.collections.map((row:any)=>row.id)).toEqual(expect.arrayContaining([payment1,payment2]));

    const missingReason=await request(app).post("/api/v1/auth/shifts/current/close").set(auth(assistantCookie)).send({countedCashMinor:14500}).expect(409);
    expect(missingReason.body.error.code).toBe("SHIFT_CASH_DIFFERENCE_REASON_REQUIRED");
    const stillOpen=await getPrisma().workShift.findUnique({where:{id:assistantShift1}});expect(stillOpen?.status).toBe("OPEN");

    const closed=await request(app).post("/api/v1/auth/shifts/current/close").set(auth(assistantCookie)).send({countedCashMinor:14500,note:"نقص 5 جنيه"}).expect(200);
    expect(closed.body.data.summary).toMatchObject({expectedCashMinor:15000,countedCashMinor:14500,cashDifferenceMinor:-500});
    const stored=await getPrisma().workShift.findUnique({where:{id:assistantShift1}});
    expect(stored).toMatchObject({status:"CLOSED",closeReason:"USER_CLOSED",expectedCashMinor:15000,countedCashMinor:14500,cashDifferenceMinor:-500,cashSettledByUserId:assistantId});
    expect(stored?.cashSettledAt).toBeTruthy();
  });

  it("keeps a confirmed payment immutable even when a reverse request is attempted",async()=>{
    const before=await getPrisma().payment.findUniqueOrThrow({where:{id:payment1}});
    const reopened=await request(app).post("/api/v1/auth/operational-context/select").set(auth(assistantCookie)).send({placeId:place}).expect(200);
    assistantShift2=reopened.body.data.currentShift.id;expect(assistantShift2).not.toBe(assistantShift1);

    const blocked=await request(app).post(`/api/v1/payments/${payment1}/reverse`).set(auth(assistantCookie)).send({reason:"cash entry correction",idempotencyKey:"p5-controls-reverse-0001"}).expect(409);
    expect(blocked.body.error.code).toBe("PAYMENT_IMMUTABLE");
    const after=await getPrisma().payment.findUniqueOrThrow({where:{id:payment1}});
    expect(after).toMatchObject({status:"POSTED",amountMinor:before.amountMinor,receiptNumber:before.receiptNumber,shiftId:assistantShift1,reversalShiftId:null,reversedAt:null});
    expect(await getPrisma().financeTransaction.count({where:{referenceType:"PAYMENT",referenceId:payment1,transactionType:"REVERSAL"}})).toBe(0);
  });

  it("requires an open shift for manual charge adjustment/cancellation and links both actions to that shift",async()=>{
    await request(app).post("/api/v1/auth/shifts/current/close").set(auth(assistantCookie)).send({countedCashMinor:0}).expect(200);
    const charge=await getPrisma().billingCharge.findFirstOrThrow({where:{studentId:student,status:"OPEN"},orderBy:{createdAt:"asc"}});
    const noShift=await request(app).post(`/api/v1/billing/charges/${charge.id}/adjust`).set(auth(assistantCookie)).send({amountMinor:100,reason:"manual accountability adjustment"}).expect(409);
    expect(noShift.body.error.code).toBe("OPEN_SHIFT_REQUIRED");

    const reopened=await request(app).post("/api/v1/auth/operational-context/select").set(auth(assistantCookie)).send({placeId:place}).expect(200);
    assistantShift3=reopened.body.data.currentShift.id;
    const adjusted=await request(app).post(`/api/v1/billing/charges/${charge.id}/adjust`).set(auth(assistantCookie)).send({amountMinor:100,reason:"manual accountability adjustment"}).expect(201);
    const adjustmentTx=await getPrisma().financeTransaction.findFirstOrThrow({where:{referenceType:"CHARGE_ADJUSTMENT",referenceId:adjusted.body.data.id}});
    expect(adjustmentTx).toMatchObject({shiftId:assistantShift3,createdByUserId:assistantId});

    await request(app).post(`/api/v1/billing/charges/${charge.id}/cancel`).set(auth(assistantCookie)).send({reason:"manual accountability cancellation"}).expect(200);
    const cancelTx=await getPrisma().financeTransaction.findFirstOrThrow({where:{referenceType:"BILLING_CHARGE_CANCEL",referenceId:charge.id}});
    expect(cancelTx).toMatchObject({shiftId:assistantShift3,createdByUserId:assistantId});
  });

  it("exposes complete student finance details and lets the owner inspect assistant shifts without widening assistant access",async()=>{
    const account=await request(app).get(`/api/v1/billing/students/${student}/account`).set(auth()).expect(200);
    const recorded=account.body.data.payments.find((row:any)=>row.id===payment1);
    expect(recorded).toBeTruthy();
    expect(recorded.collector).toMatchObject({id:assistantId,displayName:"Finance Assistant"});
    expect(recorded.shift).toMatchObject({id:assistantShift1,userId:assistantId,placeId:place});
    expect(recorded.place).toMatchObject({id:place,name:"Package5 Controls Center"});
    expect(recorded.receiptNumber).toMatch(/^RCP-\d{8}$/);
    expect(recorded.allocatedMinor).toBeGreaterThanOrEqual(0);
    expect(recorded.unappliedMinor).toBeGreaterThanOrEqual(0);
    const allocatedToGroup=(recorded.allocations??[]).find((row:any)=>row.status==="ACTIVE"&&row.charge?.group?.id===group);
    expect(allocatedToGroup).toBeTruthy();

    const manual=account.body.data.transactions.find((row:any)=>row.referenceType==="CHARGE_ADJUSTMENT");
    expect(manual).toBeTruthy();
    expect(manual.actor).toMatchObject({id:assistantId,displayName:"Finance Assistant"});
    expect(manual.shift).toMatchObject({id:assistantShift3,userId:assistantId,placeId:place});
    expect(manual.charge?.group).toMatchObject({id:group,name:"Finance Controls Group"});
    expect(manual.metadata.beforeGrossMinor).toEqual(expect.any(Number));
    expect(manual.metadata.afterGrossMinor).toEqual(expect.any(Number));
    const special=account.body.data.sensitiveActions.find((row:any)=>row.actionType==="SPECIAL_PRICE_SET");
    expect(special.actor).toMatchObject({id:assistantId,displayName:"Finance Assistant"});
    expect(special.group).toMatchObject({id:group,name:"Finance Controls Group"});
    expect(special.shift).toMatchObject({id:assistantShift1});

    const ownerHistory=await request(app).get(`/api/v1/auth/shifts/history?userId=${assistantId}&limit=100`).set(auth()).expect(200);
    expect(ownerHistory.body.data.map((row:any)=>row.id)).toEqual(expect.arrayContaining([assistantShift1,assistantShift3]));

    const closedSummary=await request(app).get(`/api/v1/auth/shifts/${assistantShift1}/financial-summary`).set(auth()).expect(200);
    expect(closedSummary.body.data.shift.user).toMatchObject({id:assistantId,displayName:"Finance Assistant"});
    expect(closedSummary.body.data.shift.settledByUser).toMatchObject({id:assistantId,displayName:"Finance Assistant"});
    expect(closedSummary.body.data.collections.find((row:any)=>row.id===payment1)?.collector).toMatchObject({id:assistantId,displayName:"Finance Assistant"});
    expect(closedSummary.body.data.collections.flatMap((row:any)=>row.allocations??[]).some((row:any)=>row.charge?.group?.id===group)).toBe(true);
    expect(closedSummary.body.data.sensitiveActions[0]).toMatchObject({actor:{id:assistantId},student:{id:student},group:{id:group}});

    const activeSummary=await request(app).get(`/api/v1/auth/shifts/${assistantShift3}/financial-summary`).set(auth()).expect(200);
    const adjustmentRow=activeSummary.body.data.transactions.find((row:any)=>row.referenceType==="CHARGE_ADJUSTMENT");
    const cancellationRow=activeSummary.body.data.transactions.find((row:any)=>row.referenceType==="BILLING_CHARGE_CANCEL");
    expect(adjustmentRow).toMatchObject({actor:{id:assistantId},student:{id:student},charge:{group:{id:group}}});
    expect(cancellationRow).toMatchObject({actor:{id:assistantId},student:{id:student},charge:{group:{id:group}}});

    const owner=await getPrisma().user.findUniqueOrThrow({where:{email:"owner-p5-controls@test.local"}});
    const ownerShift=await getPrisma().workShift.findFirstOrThrow({where:{userId:owner.id},orderBy:{openedAt:"asc"}});
    await request(app).get(`/api/v1/auth/shifts/${ownerShift.id}/financial-summary`).set(auth(assistantCookie)).expect(403);
  });

  it("blocks place switching for a financially active shift and still allows automatic switching for an empty shift",async()=>{
    const second=await request(app).post("/api/v1/places").set(auth()).send({name:"Package5 Controls Second Center"}).expect(201);
    const secondPlace=second.body.data.id;
    await request(app).patch(`/api/v1/assistants/${assistantId}`).set(auth()).send({
      placeIds:[place,secondPlace],
      permissions:["BILLING_VIEW","BILLING_MANAGE","PAYMENTS_VIEW","PAYMENTS_COLLECT","BILLING_SPECIAL_PRICE","BILLING_EXEMPT"]
    }).expect(200);

    const blocked=await request(app).post("/api/v1/auth/operational-context/select").set(auth(assistantCookie)).send({placeId:secondPlace}).expect(409);
    expect(blocked.body.error.code).toBe("SHIFT_SETTLEMENT_REQUIRED");
    const stillOpen=await getPrisma().workShift.findUniqueOrThrow({where:{id:assistantShift3}});
    expect(stillOpen).toMatchObject({status:"OPEN",placeId:place});

    await request(app).post("/api/v1/auth/shifts/current/close").set(auth(assistantCookie)).send({countedCashMinor:0}).expect(200);
    const switched=await request(app).post("/api/v1/auth/operational-context/select").set(auth(assistantCookie)).send({placeId:secondPlace}).expect(200);
    const emptySecondShift=switched.body.data.currentShift.id as string;
    const back=await request(app).post("/api/v1/auth/operational-context/select").set(auth(assistantCookie)).send({placeId:place}).expect(200);
    expect(back.body.data.activePlaceId).toBe(place);
    const emptyClosed=await getPrisma().workShift.findUniqueOrThrow({where:{id:emptySecondShift}});
    expect(emptyClosed).toMatchObject({status:"CLOSED",closeReason:"PLACE_SWITCH"});
  });

});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
