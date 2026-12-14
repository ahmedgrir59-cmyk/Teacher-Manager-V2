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
const dir=mkdtempSync(join(tmpdir(),"tm-v2-stage3-"));
const dbPath=join(dir,"stage3.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});
const app=createApp({entitlement:{licenseId:"TM-STAGE3",deviceId:"DEV-STAGE3",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:100,graceStudentSlots:20,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,finance:true}}});

let ownerCookie="",place1="",place2="";
const ownerAuth=()=>({Cookie:ownerCookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};

async function createGroup(name:string,options:{placeId?:string;scheduled?:boolean}={}){
  const scheduled=options.scheduled??false;
  const response=await request(app).post("/api/v1/groups").set(ownerAuth()).send({
    placeId:options.placeId??place1,
    name,
    scheduleMode:scheduled?"FIXED":"FLEXIBLE",
    capacity:25,
    schedules:scheduled?[{weekday:6,localStartMinutes:1020,durationMinutes:90,startsOn:"2026-09-01",endsOn:"2027-06-30"}]:[]
  }).expect(201);
  return response.body.data;
}

async function createStudent(name:string,groupId?:string){
  const response=await request(app).post("/api/v1/students").set(ownerAuth()).send({placeId:place1,fullName:name,groupId}).expect(201);
  return response.body.data;
}

describe("Stage 3 safe group lifecycle",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner@stage3.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner@stage3.local",password:"VeryStrong123"}).expect(200);
    ownerCookie=cookieOf(login);if(!ownerCookie)throw new Error("OWNER_COOKIE_MISSING");
    const p1=await request(app).post("/api/v1/places").set(ownerAuth()).send({name:"Stage3 Main"}).expect(201);place1=p1.body.data.id;
    const p2=await request(app).post("/api/v1/places").set(ownerAuth()).send({name:"Stage3 Other"}).expect(201);place2=p2.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(ownerAuth()).send({placeId:place1}).expect(200);
  });

  it("1. deletes only a pristine group and preserves an audit tombstone",async()=>{
    const group=await createGroup("Pristine Delete");
    const workspace=await request(app).get(`/api/v1/groups/${group.id}/workspace`).set(ownerAuth()).expect(200);
    expect(workspace.body.data.deletionSafety).toMatchObject({canDelete:true,blockers:[],counts:{memberships:0,membershipPeriods:0,scheduleRules:0,sessions:0,assessments:0}});

    await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"created by mistake",expectedVersion:group.version}).expect(200);

    const prisma=getPrisma();
    expect(await prisma.studyGroup.count({where:{id:group.id}})).toBe(0);
    expect(await prisma.auditLog.count({where:{entityType:"GROUP",entityId:group.id,eventType:"GROUP_DELETED"}})).toBe(1);
  });

  it("2. blocks deletion when current membership exists and preserves student membership history",async()=>{
    const group=await createGroup("Membership Block");
    const student=await createStudent("Membership Student",group.id);
    const blocked=await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"should block",expectedVersion:group.version});
    expect(blocked.status).toBe(409);expect(blocked.body.error.code).toBe("GROUP_DELETE_BLOCKED_HISTORY");

    const prisma=getPrisma();
    expect(await prisma.studyGroup.count({where:{id:group.id}})).toBe(1);
    expect(await prisma.student.count({where:{id:student.id}})).toBe(1);
    expect(await prisma.groupMembership.count({where:{groupId:group.id,studentId:student.id,leftAt:null}})).toBe(1);
    expect(await prisma.groupMembershipPeriod.count({where:{groupId:group.id,studentId:student.id,leftAt:null}})).toBe(1);
  });

  it("3. historical membership remains a delete blocker after removal",async()=>{
    const group=await createGroup("Membership History Block");
    const student=await createStudent("Former Student",group.id);
    await request(app).delete(`/api/v1/groups/${group.id}/students/${student.id}`).set(ownerAuth()).expect(200);

    const workspace=await request(app).get(`/api/v1/groups/${group.id}/workspace`).set(ownerAuth()).expect(200);
    expect(workspace.body.data.deletionSafety.canDelete).toBe(false);
    expect(workspace.body.data.deletionSafety.counts.memberships).toBe(1);
    expect(workspace.body.data.deletionSafety.counts.membershipPeriods).toBe(1);

    const blocked=await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"history exists",expectedVersion:group.version});
    expect(blocked.status).toBe(409);
    expect(await getPrisma().groupMembershipPeriod.count({where:{groupId:group.id,studentId:student.id,leftAt:{not:null}}})).toBe(1);
  });

  it("4. archived recurring schedule history blocks hard deletion",async()=>{
    const group=await createGroup("Schedule History Block",{scheduled:true});
    const workspace=await request(app).get(`/api/v1/groups/${group.id}/workspace`).set(ownerAuth()).expect(200);
    const rule=workspace.body.data.group.scheduleRules[0];
    await request(app).delete(`/api/v1/groups/${group.id}/schedules/${rule.id}`).set(ownerAuth()).send({reason:"stop old schedule",expectedVersion:rule.version}).expect(200);

    const refreshed=await request(app).get(`/api/v1/groups/${group.id}/workspace`).set(ownerAuth()).expect(200);
    expect(refreshed.body.data.group.scheduleRules).toHaveLength(0);
    expect(refreshed.body.data.deletionSafety.counts.scheduleRules).toBe(1);
    await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"history exists",expectedVersion:group.version}).expect(409);
    expect(await getPrisma().groupScheduleRule.count({where:{groupId:group.id,status:"ARCHIVED"}})).toBe(1);
  });

  it("5. session-linked attendance and financial due survive a blocked delete",async()=>{
    const group=await createGroup("Session History Block");
    const student=await createStudent("Session History Student");
    const prisma=getPrisma();
    const sessionId=randomUUID(),attendanceId=randomUUID(),chargeId=randomUUID();
    await prisma.scheduledSession.create({data:{id:sessionId,groupId:group.id,placeId:place1,title:"Historical Session",scheduledStart:new Date("2026-09-05T14:00:00.000Z"),scheduledEnd:new Date("2026-09-05T15:30:00.000Z"),status:"COMPLETED"}});
    await prisma.attendanceRecord.create({data:{id:attendanceId,sessionId,studentId:student.id,status:"PRESENT",source:"MANUAL",occurredAt:new Date("2026-09-05T14:05:00.000Z")}});
    await prisma.billingCharge.create({data:{id:chargeId,studentId:student.id,sourceSessionId:sessionId,sourceType:"SESSION",sourceKey:`stage3-session-charge-${sessionId}`,description:"Historical session due",amountMinor:5000,dueDate:new Date("2026-09-01T00:00:00.000Z"),graceDeadline:new Date("2026-09-05T00:00:00.000Z"),status:"OPEN"}});

    await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"must preserve history",expectedVersion:group.version}).expect(409);

    expect(await prisma.studyGroup.count({where:{id:group.id}})).toBe(1);
    expect(await prisma.scheduledSession.count({where:{id:sessionId,groupId:group.id}})).toBe(1);
    expect(await prisma.attendanceRecord.count({where:{id:attendanceId,studentId:student.id}})).toBe(1);
    expect(await prisma.billingCharge.count({where:{id:chargeId,studentId:student.id,sourceSessionId:sessionId}})).toBe(1);
  });

  it("6. assessment and grade history block deletion and remain intact",async()=>{
    const group=await createGroup("Assessment History Block");
    const student=await createStudent("Assessment Student");
    const prisma=getPrisma(),assessmentId=randomUUID(),gradeId=randomUUID();
    await prisma.assessment.create({data:{id:assessmentId,groupId:group.id,title:"Historical Exam",maxScore:20,assessmentDate:new Date("2026-09-06T12:00:00.000Z")}});
    await prisma.gradeRecord.create({data:{id:gradeId,assessmentId,studentId:student.id,score:18}});

    await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"must preserve grades",expectedVersion:group.version}).expect(409);
    expect(await prisma.assessment.count({where:{id:assessmentId,groupId:group.id}})).toBe(1);
    expect(await prisma.gradeRecord.count({where:{id:gradeId,assessmentId,studentId:student.id}})).toBe(1);
  });

  it("7. archive still preserves the group while closing active memberships and schedules",async()=>{
    const group=await createGroup("Archive Preserve",{scheduled:true});
    const student=await createStudent("Archive Student",group.id);
    await request(app).post(`/api/v1/groups/${group.id}/archive`).set(ownerAuth()).send({reason:"end of course",expectedVersion:group.version}).expect(200);

    const prisma=getPrisma(),archived=await prisma.studyGroup.findUniqueOrThrow({where:{id:group.id}});
    expect(archived.status).toBe("ARCHIVED");
    expect(await prisma.groupMembership.count({where:{groupId:group.id,studentId:student.id,leftAt:{not:null}}})).toBe(1);
    expect(await prisma.groupMembershipPeriod.count({where:{groupId:group.id,studentId:student.id,leftAt:{not:null}}})).toBe(1);
    expect(await prisma.groupScheduleRule.count({where:{groupId:group.id,status:"ARCHIVED"}})).toBe(1);

    await request(app).delete(`/api/v1/groups/${group.id}`).set(ownerAuth()).send({reason:"still has history",expectedVersion:archived.version}).expect(409);
    expect(await prisma.studyGroup.count({where:{id:group.id}})).toBe(1);
  });

  it("8. delete reuses GROUPS_ARCHIVE permission and does not broaden assistant access",async()=>{
    const group=await createGroup("Permission Block");
    await request(app).post("/api/v1/assistants").set(ownerAuth()).send({displayName:"View Assistant",email:"viewer@stage3.local",temporaryPassword:"TempStrong123",placeIds:[place1],permissions:["GROUPS_VIEW"]}).expect(201);
    const first=await request(app).post("/api/v1/auth/login").send({email:"viewer@stage3.local",password:"TempStrong123"}).expect(200),firstCookie=cookieOf(first);
    await request(app).post("/api/v1/auth/change-password").set({Cookie:firstCookie}).send({currentPassword:"TempStrong123",newPassword:"NewStrong123"}).expect(200);
    const login=await request(app).post("/api/v1/auth/login").send({email:"viewer@stage3.local",password:"NewStrong123"}).expect(200),assistantCookie=cookieOf(login);

    await request(app).delete(`/api/v1/groups/${group.id}`).set({Cookie:assistantCookie}).send({reason:"not permitted",expectedVersion:group.version}).expect(403);
    expect(await getPrisma().studyGroup.count({where:{id:group.id}})).toBe(1);
  });

  it("9. place scope still blocks group deletion outside assistant access",async()=>{
    const group=await getPrisma().studyGroup.create({data:{id:randomUUID(),name:"Other Place Delete",normalizedName:"other place delete",scheduleMode:"FLEXIBLE",capacity:25,status:"ACTIVE",placeId:place2}});
    await request(app).post("/api/v1/assistants").set(ownerAuth()).send({displayName:"Archive Assistant",email:"archiver@stage3.local",temporaryPassword:"TempStrong123",placeIds:[place1],permissions:["GROUPS_VIEW","GROUPS_ARCHIVE"]}).expect(201);
    const first=await request(app).post("/api/v1/auth/login").send({email:"archiver@stage3.local",password:"TempStrong123"}).expect(200),firstCookie=cookieOf(first);
    await request(app).post("/api/v1/auth/change-password").set({Cookie:firstCookie}).send({currentPassword:"TempStrong123",newPassword:"NewStrong123"}).expect(200);
    const login=await request(app).post("/api/v1/auth/login").send({email:"archiver@stage3.local",password:"NewStrong123"}).expect(200),assistantCookie=cookieOf(login);

    await request(app).delete(`/api/v1/groups/${group.id}`).set({Cookie:assistantCookie}).send({reason:"wrong place",expectedVersion:group.version}).expect(403);
    expect(await getPrisma().studyGroup.count({where:{id:group.id}})).toBe(1);
  });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
