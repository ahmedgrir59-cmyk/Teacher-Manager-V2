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
const dir=mkdtempSync(join(tmpdir(),"tm-v2-package3-1-")),dbPath=join(dir,"package3-1.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});
const app=createApp({entitlement:{licenseId:"TM-P31",deviceId:"DEV-P31",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:20,graceStudentSlots:5,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true,finance:true,reports:true,messaging:true}}});
let cookie="",placeId="",groupId="";const students:string[]=[];
const auth=()=>({Cookie:cookie});
const cookieOf=(response:any)=>{const value=response.headers["set-cookie"];return Array.isArray(value)?((value[0]??"").split(";")[0]??""):(typeof value==="string"?(value.split(";")[0]??""):"");};

describe("Package 3.1 attendance flow closure",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner-p31@test.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner-p31@test.local",password:"VeryStrong123"}).expect(200);cookie=cookieOf(login);
    const place=await request(app).post("/api/v1/places").set(auth()).send({name:"Package 3.1 Center"}).expect(201);placeId=place.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId}).expect(200);
    const group=await request(app).post("/api/v1/groups").set(auth()).send({placeId,name:"Flexible Attendance Group",educationStage:"SECONDARY",gradeLevel:"الصف الأول الثانوي",academicYear:"2026/2027",scheduleMode:"FLEXIBLE",capacity:20,schedules:[]}).expect(201);groupId=group.body.data.id;
    for(const name of ["Ahmed P31","Mona P31","Salma P31"]){const student=await request(app).post("/api/v1/students").set(auth()).send({placeId,fullName:name,groupId}).expect(201);students.push(student.body.data.id);}
    await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:students}).expect(200);
  });

  it("starts attendance, reuses open session, bulk marks roster, and close records absences",async()=>{
    const first=await request(app).post(`/api/v1/scheduling/groups/${groupId}/start-attendance`).set(auth()).send({}).expect(201);
    expect(first.body.data.startMode).toBe("ONE_OFF");expect(first.body.data.session.status).toBe("OPEN");const firstSession=first.body.data.session.id as string;
    const replay=await request(app).post(`/api/v1/scheduling/groups/${groupId}/start-attendance`).set(auth()).send({}).expect(200);
    expect(replay.body.data.startMode).toBe("EXISTING_OPEN");expect(replay.body.data.session.id).toBe(firstSession);
    const roster=await request(app).get(`/api/v1/attendance/sessions/${firstSession}`).set(auth()).expect(200);expect(roster.body.data.roster).toHaveLength(3);
    await request(app).post("/api/v1/attendance/manual").set(auth()).send({sessionId:firstSession,studentId:students[0],status:"PRESENT",idempotencyKey:"p31-manual-000001"}).expect(200);
    const bulk=await request(app).post(`/api/v1/attendance/sessions/${firstSession}/mark-unrecorded-present`).set(auth()).send({}).expect(200);
    expect(bulk.body.data).toMatchObject({eligibleStudents:3,recorded:2,alreadyRecorded:1});
    const afterBulk=await request(app).get(`/api/v1/attendance/sessions/${firstSession}`).set(auth()).expect(200);
    const firstStatuses=new Map(afterBulk.body.data.records.filter((r:any)=>!r.voidedAt).map((r:any)=>[r.studentId,r.status]));
    expect(students.map(id=>firstStatuses.get(id))).toEqual(["PRESENT","PRESENT","PRESENT"]);
    const closedFirst=await request(app).post(`/api/v1/attendance/sessions/${firstSession}/close`).set(auth()).send({}).expect(200);expect(closedFirst.body.data.absentCreated).toBe(0);
    await getPrisma().scheduledSession.update({where:{id:firstSession},data:{scheduledStart:new Date(Date.now()-2*60*60_000),scheduledEnd:new Date(Date.now()-60*60_000)}});
    const second=await request(app).post(`/api/v1/scheduling/groups/${groupId}/start-attendance`).set(auth()).send({}).expect(201);
    expect(second.body.data.startMode).toBe("ONE_OFF");const secondSession=second.body.data.session.id as string;expect(secondSession).not.toBe(firstSession);
    await request(app).post("/api/v1/attendance/manual").set(auth()).send({sessionId:secondSession,studentId:students[0],status:"PRESENT",idempotencyKey:"p31-manual-000002"}).expect(200);
    const closedSecond=await request(app).post(`/api/v1/attendance/sessions/${secondSession}/close`).set(auth()).send({}).expect(200);
    expect(closedSecond.body.data).toMatchObject({eligibleStudents:3,absentCreated:2,alreadyRecorded:1});
    const final=await request(app).get(`/api/v1/attendance/sessions/${secondSession}`).set(auth()).expect(200);
    const finalStatuses=new Map(final.body.data.records.filter((r:any)=>!r.voidedAt).map((r:any)=>[r.studentId,r.status]));
    expect(finalStatuses.get(students[0])).toBe("PRESENT");expect(finalStatuses.get(students[1])).toBe("ABSENT");expect(finalStatuses.get(students[2])).toBe("ABSENT");
    const summary=await request(app).get(`/api/v1/attendance/today-summary?placeId=${placeId}`).set(auth()).expect(200);
    expect(summary.body.data.absenceCount).toBe(2);
    expect(summary.body.data.uniqueAbsentStudents).toBe(2);
    expect(summary.body.data.items.map((x:any)=>x.student.id).sort()).toEqual([students[1],students[2]].sort());
    const otherPlace=await request(app).post("/api/v1/places").set(auth()).send({name:"Package 3.1 Other Center"}).expect(201);
    const otherPlaceId=otherPlace.body.data.id as string;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:otherPlaceId}).expect(200);
    const otherGroup=await request(app).post("/api/v1/groups").set(auth()).send({placeId:otherPlaceId,name:"Other Place Attendance Group",educationStage:"SECONDARY",gradeLevel:"الصف الأول الثانوي",academicYear:"2026/2027",scheduleMode:"FLEXIBLE",capacity:20,schedules:[]}).expect(201);
    const otherStudent=await request(app).post("/api/v1/students").set(auth()).send({placeId:otherPlaceId,fullName:"Other Place Student",groupId:otherGroup.body.data.id}).expect(201);
    await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[otherStudent.body.data.id]}).expect(200);
    const otherSession=await request(app).post(`/api/v1/scheduling/groups/${otherGroup.body.data.id}/start-attendance`).set(auth()).send({}).expect(201);
    await request(app).post(`/api/v1/attendance/sessions/${otherSession.body.data.session.id}/close`).set(auth()).send({}).expect(200);
    const otherSummary=await request(app).get(`/api/v1/attendance/today-summary?placeId=${otherPlaceId}`).set(auth()).expect(200);
    expect(otherSummary.body.data.absenceCount).toBe(1);
    expect(otherSummary.body.data.uniqueAbsentStudents).toBe(1);
    expect(otherSummary.body.data.items.map((x:any)=>x.student.id)).toEqual([otherStudent.body.data.id]);
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId}).expect(200);
    const isolatedSummary=await request(app).get(`/api/v1/attendance/today-summary?placeId=${placeId}`).set(auth()).expect(200);
    expect(isolatedSummary.body.data.absenceCount).toBe(2);
    expect(isolatedSummary.body.data.uniqueAbsentStudents).toBe(2);
    expect(isolatedSummary.body.data.items.some((x:any)=>x.student.id===otherStudent.body.data.id)).toBe(false);
  });

  it("closes an OPEN attendance session even when its scheduled clock is still ahead and auto-closes it when another group starts",async()=>{
    const first=await request(app).post(`/api/v1/scheduling/groups/${groupId}/start-attendance`).set(auth()).send({}).expect(201);
    const firstSession=first.body.data.session.id as string;
    await getPrisma().scheduledSession.update({where:{id:firstSession},data:{scheduledStart:new Date(Date.now()+2*60*60_000),scheduledEnd:new Date(Date.now()+3*60*60_000)}});
    const closedFuture=await request(app).post(`/api/v1/attendance/sessions/${firstSession}/close`).set(auth()).send({}).expect(200);
    expect(closedFuture.body.data.completed).toBe(true);
    expect((await getPrisma().scheduledSession.findUniqueOrThrow({where:{id:firstSession}})).status).toBe("COMPLETED");

    const reopened=await request(app).post(`/api/v1/scheduling/groups/${groupId}/start-attendance`).set(auth()).send({}).expect(201);
    const reopenedId=reopened.body.data.session.id as string;
    const other=await request(app).post("/api/v1/groups").set(auth()).send({placeId,name:"Second Attendance Group",educationStage:"SECONDARY",gradeLevel:"الصف الأول الثانوي",academicYear:"2026/2027",scheduleMode:"FLEXIBLE",capacity:20,schedules:[]}).expect(201);
    const second=await request(app).post(`/api/v1/scheduling/groups/${other.body.data.id}/start-attendance`).set(auth()).send({}).expect(201);
    expect(second.body.data.session.status).toBe("OPEN");
    expect((await getPrisma().scheduledSession.findUniqueOrThrow({where:{id:reopenedId}})).status).toBe("COMPLETED");
  });

});
afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
