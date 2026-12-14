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
const dir=mkdtempSync(join(tmpdir(),"tm-v2-stage2-"));
const dbPath=join(dir,"stage2.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});
const app=createApp({entitlement:{licenseId:"TM-STAGE2",deviceId:"DEV-STAGE2",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:50,graceStudentSlots:10,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,finance:true}}});
let ownerCookie="",place1="",place2="",groupA="",groupB="",groupC="",studentId="";
const ownerAuth=()=>({Cookie:ownerCookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};

async function createGroup(name:string,weekday:number,start:number){
  const response=await request(app).post("/api/v1/groups").set(ownerAuth()).send({placeId:place1,name,educationStage:"PREPARATORY",gradeLevel:"الصف الثاني الإعدادي",academicYear:"2026/2027",scheduleMode:"FIXED",capacity:25,schedules:[{weekday,localStartMinutes:start,durationMinutes:90,startsOn:"2026-09-01",endsOn:"2027-06-30"}]}).expect(201);
  return response.body.data.id as string;
}

describe("Stage 2 student membership semantics",()=>{
  let attendanceId="",sessionId="",assessmentId="",gradeId="",chargeId="",paymentId="",allocationId="";

  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner@stage2.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner@stage2.local",password:"VeryStrong123"}).expect(200);ownerCookie=cookieOf(login);if(!ownerCookie)throw new Error("OWNER_COOKIE_MISSING");
    const p1=await request(app).post("/api/v1/places").set(ownerAuth()).send({name:"Stage2 Main"}).expect(201);place1=p1.body.data.id;
    const p2=await request(app).post("/api/v1/places").set(ownerAuth()).send({name:"Stage2 Other"}).expect(201);place2=p2.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(ownerAuth()).send({placeId:place1}).expect(200);
    groupA=await createGroup("2 Prep A",6,1020);
    groupB=await createGroup("2 Prep B",2,1080);
    groupC=await createGroup("2 Prep C",4,1140);
  });

  it("1. creates a new student and attaches it atomically to the selected group",async()=>{
    const created=await request(app).post("/api/v1/students").set(ownerAuth()).send({placeId:place1,groupId:groupA,educationStage:"PREPARATORY",gradeLevel:"الصف الثاني الإعدادي",fullName:"Stage2 Student",phone:"01010000001",guardianName:"Stage2 Guardian",guardianPhone:"01020000001",guardianEmail:"guardian@stage2.local"}).expect(201);
    studentId=created.body.data.id;
    expect(created.body.data.educationStage).toBe("PREPARATORY");
    const prisma=getPrisma();
    expect(await prisma.groupMembership.count({where:{groupId:groupA,studentId,leftAt:null}})).toBe(1);
    expect(await prisma.groupMembershipPeriod.count({where:{groupId:groupA,studentId,leftAt:null}})).toBe(1);
  });

  it("2. adds an existing student to another group without losing current membership",async()=>{
    await request(app).post(`/api/v1/groups/${groupB}/students/${studentId}`).set(ownerAuth()).expect(200);
    const prisma=getPrisma();
    expect(await prisma.groupMembership.count({where:{studentId,leftAt:null}})).toBe(2);
    expect(await prisma.groupMembership.count({where:{studentId,groupId:{in:[groupA,groupB]},leftAt:null}})).toBe(2);
  });

  it("3. transfer closes only the selected source membership/period and creates target membership/period",async()=>{
    const prisma=getPrisma(),owner=await prisma.user.findUniqueOrThrow({where:{email:"owner@stage2.local"}}),shift=await prisma.workShift.findFirstOrThrow({where:{userId:owner.id,status:"OPEN",placeId:place1}});
    sessionId=randomUUID();assessmentId=randomUUID();attendanceId=randomUUID();gradeId=randomUUID();chargeId=randomUUID();paymentId=randomUUID();allocationId=randomUUID();
    await prisma.scheduledSession.create({data:{id:sessionId,groupId:groupA,placeId:place1,title:"Historical Session",scheduledStart:new Date("2026-09-05T14:00:00.000Z"),scheduledEnd:new Date("2026-09-05T15:30:00.000Z"),status:"COMPLETED"}});
    await prisma.attendanceRecord.create({data:{id:attendanceId,sessionId,studentId,status:"PRESENT",source:"MANUAL",occurredAt:new Date("2026-09-05T14:05:00.000Z")}});
    await prisma.assessment.create({data:{id:assessmentId,groupId:groupA,title:"Historical Exam",maxScore:20,assessmentDate:new Date("2026-09-06T12:00:00.000Z")}});
    await prisma.gradeRecord.create({data:{id:gradeId,assessmentId,studentId,score:18}});
    await prisma.billingCharge.create({data:{id:chargeId,studentId,sourceType:"MANUAL",sourceKey:`stage2-charge-${studentId}`,description:"Historical Due",amountMinor:10000,dueDate:new Date("2026-09-01T00:00:00.000Z"),graceDeadline:new Date("2026-09-05T00:00:00.000Z"),status:"OPEN"}});
    await prisma.payment.create({data:{id:paymentId,studentId,placeId:place1,shiftId:shift.id,createdByUserId:owner.id,receiptNumber:`STAGE2-${Date.now()}`,amountMinor:4000,idempotencyKey:`stage2-payment-${studentId}`,requestHash:"stage2-test",occurredAt:new Date("2026-09-02T10:00:00.000Z")}});
    await prisma.paymentAllocation.create({data:{id:allocationId,paymentId,chargeId,amountMinor:4000}});

    await request(app).post(`/api/v1/groups/${groupC}/students/${studentId}/transfer`).set(ownerAuth()).send({sourceGroupId:groupA}).expect(200);

    const source=await prisma.groupMembership.findUniqueOrThrow({where:{groupId_studentId:{groupId:groupA,studentId}}}),target=await prisma.groupMembership.findUniqueOrThrow({where:{groupId_studentId:{groupId:groupC,studentId}}});
    expect(source.leftAt).not.toBeNull();expect(target.leftAt).toBeNull();
    expect(await prisma.groupMembershipPeriod.count({where:{groupId:groupA,studentId,leftAt:{not:null}}})).toBe(1);
    expect(await prisma.groupMembershipPeriod.count({where:{groupId:groupC,studentId,leftAt:null}})).toBe(1);
    expect(await prisma.groupMembership.count({where:{groupId:groupB,studentId,leftAt:null}})).toBe(1);
  });

  it("4. transfer preserves attendance history",async()=>{
    expect(await getPrisma().attendanceRecord.count({where:{id:attendanceId,studentId,sessionId}})).toBe(1);
  });

  it("5. transfer preserves grade history",async()=>{
    expect(await getPrisma().gradeRecord.count({where:{id:gradeId,studentId,assessmentId}})).toBe(1);
  });

  it("6. transfer preserves billing/payment/allocation history",async()=>{
    const prisma=getPrisma();
    expect(await prisma.billingCharge.count({where:{id:chargeId,studentId,amountMinor:10000}})).toBe(1);
    expect(await prisma.payment.count({where:{id:paymentId,studentId,amountMinor:4000}})).toBe(1);
    expect(await prisma.paymentAllocation.count({where:{id:allocationId,paymentId,chargeId,amountMinor:4000}})).toBe(1);
  });

  it("7. removal closes only that group membership and does not delete the student",async()=>{
    await request(app).delete(`/api/v1/groups/${groupB}/students/${studentId}`).set(ownerAuth()).expect(200);
    const prisma=getPrisma();
    expect(await prisma.student.count({where:{id:studentId}})).toBe(1);
    expect(await prisma.groupMembership.count({where:{groupId:groupB,studentId,leftAt:{not:null}}})).toBe(1);
    expect(await prisma.groupMembershipPeriod.count({where:{groupId:groupB,studentId,leftAt:{not:null}}})).toBe(1);
    expect(await prisma.groupMembership.count({where:{groupId:groupC,studentId,leftAt:null}})).toBe(1);
  });

  it("8. stage/grade filtering and membership assignment reject mismatched groups server-side",async()=>{
    const mismatch=await request(app).get(`/api/v1/groups?placeId=${place1}&educationStage=PRIMARY&gradeLevel=${encodeURIComponent("الصف الثاني الإعدادي")}`).set(ownerAuth());expect(mismatch.status).toBe(400);expect(mismatch.body.error.code).toBe("GROUP_STAGE_GRADE_MISMATCH");
    const badStudent=await request(app).post("/api/v1/students").set(ownerAuth()).send({placeId:place1,groupId:groupC,educationStage:"PRIMARY",gradeLevel:"الصف الأول الابتدائي",fullName:"Wrong Academic"});expect(badStudent.status).toBe(409);expect(badStudent.body.error.code).toBe("STUDENT_GROUP_ACADEMIC_MISMATCH");
    const primary=await request(app).post("/api/v1/students").set(ownerAuth()).send({placeId:place1,educationStage:"PRIMARY",gradeLevel:"الصف الأول الابتدائي",fullName:"Primary Student"}).expect(201);
    const addMismatch=await request(app).post(`/api/v1/groups/${groupC}/students/${primary.body.data.id}`).set(ownerAuth());expect(addMismatch.status).toBe(409);expect(addMismatch.body.error.code).toBe("STUDENT_GROUP_ACADEMIC_MISMATCH");
  });

  it("9. global-search-backed actions respect permissions and active-place scope",async()=>{
    const assistant=await request(app).post("/api/v1/assistants").set(ownerAuth()).send({displayName:"Search Assistant",email:"assistant@stage2.local",temporaryPassword:"TempStrong123",placeIds:[place1],permissions:["STUDENTS_VIEW","GROUPS_VIEW"]}).expect(201);
    expect(assistant.body.data.id).toBeTruthy();
    const firstLogin=await request(app).post("/api/v1/auth/login").send({email:"assistant@stage2.local",password:"TempStrong123"}).expect(200),firstCookie=cookieOf(firstLogin);
    await request(app).post("/api/v1/auth/change-password").set({Cookie:firstCookie}).send({currentPassword:"TempStrong123",newPassword:"NewStrong123"}).expect(200);
    const login=await request(app).post("/api/v1/auth/login").send({email:"assistant@stage2.local",password:"NewStrong123"}).expect(200),assistantCookie=cookieOf(login);
    const search=await request(app).get(`/api/v1/students?search=Stage2&placeId=${place1}`).set({Cookie:assistantCookie}).expect(200);expect(search.body.data.some((s:any)=>s.id===studentId)).toBe(true);
    await request(app).post(`/api/v1/groups/${groupA}/students/${studentId}`).set({Cookie:assistantCookie}).expect(403);
    const current=await request(app).get(`/api/v1/students/${studentId}`).set({Cookie:assistantCookie}).expect(200);
    await request(app).post(`/api/v1/students/${studentId}/archive`).set({Cookie:assistantCookie}).send({reason:"not allowed",expectedVersion:current.body.data.version}).expect(403);
    await request(app).get(`/api/v1/students?placeId=${place2}`).set({Cookie:assistantCookie}).expect(403);
  });

  it("10. group selector endpoint exposes recurring schedule, place and capacity metadata",async()=>{
    const filtered=await request(app).get(`/api/v1/groups?placeId=${place1}&status=ACTIVE&educationStage=PREPARATORY&gradeLevel=${encodeURIComponent("الصف الثاني الإعدادي")}`).set(ownerAuth()).expect(200);
    const ids=new Set(filtered.body.data.map((g:any)=>g.id));expect(ids.has(groupA)).toBe(true);expect(ids.has(groupB)).toBe(true);expect(ids.has(groupC)).toBe(true);
    const option=filtered.body.data.find((g:any)=>g.id===groupC);
    expect(option.place.id).toBe(place1);expect(option.capacity).toBe(25);expect(typeof option._count.memberships).toBe("number");expect(option.scheduleRules[0]).toMatchObject({weekday:4,localStartMinutes:1140,durationMinutes:90});
  });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
