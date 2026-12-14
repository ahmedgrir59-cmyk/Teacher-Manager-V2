import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { closePrisma, getPrisma } from "../src/db.js";
import { setDataProtectionKey } from "../src/data-protection.js";

const repoRoot=resolve(fileURLToPath(new URL("../../../",import.meta.url)));
const dir=mkdtempSync(join(tmpdir(),"tm-v2-p4-")); const dbPath=join(dir,"phase4.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`; const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});
setDataProtectionKey("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
const app=createApp({entitlement:{licenseId:"TM-P4",deviceId:"DEV-P4",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:3,graceStudentSlots:0,entitlementVersion:1,features:{students:true,groups:true,scheduling:true,attendance:true,grades:true,cards:true}}});
let sessionCookie="",place="",group="",session="",student1="",student2="",student2Code="",pendingStudent="",assessment="",qrToken="",student2Qr="",attendanceId="";
const auth=()=>({Cookie:sessionCookie});

describe("Phase 4 attendance, grades and cards",()=>{
 beforeAll(async()=>{
  await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner-p4@test.local",password:"VeryStrong123"}).expect(201);
  const login=await request(app).post("/api/v1/auth/login").send({email:"owner-p4@test.local",password:"VeryStrong123"}).expect(200);const setCookie=login.headers["set-cookie"];sessionCookie=Array.isArray(setCookie)?((setCookie[0]??"").split(";")[0]??""):(typeof setCookie==="string"?(setCookie.split(";")[0]??""):"");if(!sessionCookie)throw new Error("TEST_SESSION_COOKIE_MISSING");
  const p=await request(app).post("/api/v1/places").set(auth()).send({name:"Phase4 Center"}).expect(201);place=p.body.data.id;
  await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place}).expect(200);
  const s1=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Card Student"}).expect(201);student1=s1.body.data.id;
  const s2=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Outside Student"}).expect(201);student2=s2.body.data.id;student2Code=s2.body.data.studentCode;
  const s3=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Third Active"}).expect(201);
  const activated=await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[student1,student2,s3.body.data.id]}).expect(200);expect(activated.body.data.activatedCount).toBe(3);
  const s4=await request(app).post("/api/v1/students").set(auth()).send({placeId:place,fullName:"Pending Student"}).expect(201);pendingStudent=s4.body.data.id;expect(s4.body.data.serviceStatus).toBe("PENDING_PAYMENT");
  const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place,name:"Phase4 Group",capacity:20}).expect(201);group=g.body.data.id;
  await request(app).post(`/api/v1/groups/${group}/students/${student1}`).set(auth()).expect(200);await getPrisma().groupMembershipPeriod.updateMany({where:{groupId:group,studentId:student1},data:{enrolledAt:new Date("2026-09-01T00:00:00.000Z")}});
  const one=await request(app).post("/api/v1/scheduling/one-off").set(auth()).send({groupId:group,scheduledStart:"2026-09-11T08:00:00.000Z",scheduledEnd:"2026-09-11T09:00:00.000Z",title:"Attendance Session"}).expect(201);session=one.body.data.id;
 });
 it("exports active cards and reports pending first scan",async()=>{
  const exp=await request(app).post("/api/v1/cards/export/new").set(auth()).send({placeId:place}).expect(201);expect(exp.body.data.itemCount).toBe(3);qrToken=exp.body.data.rows.find((x:any)=>x.studentId===student1).qrToken;student2Qr=exp.body.data.rows.find((x:any)=>x.studentId===student2).qrToken;
  const pending=await request(app).get(`/api/v1/cards/pending-first-scan?placeId=${place}`).set(auth()).expect(200);expect(pending.body.data.some((x:any)=>x.student.id===student1)).toBe(true);expect(pending.body.data.some((x:any)=>x.student.id===pendingStudent)).toBe(false);
  const latest=await request(app).get("/api/v1/cards/exports/latest").set(auth()).expect(200);expect(latest.body.data.rows.length).toBe(3);
 });
 it("requires a physical card credential for explicit first-scan confirmation",async()=>{
  const manual=await request(app).post("/api/v1/cards/scan/confirm").set(auth()).send({payload:student2Code});expect(manual.status).toBe(409);expect(manual.body.error.code).toBe("CARD_PHYSICAL_SCAN_REQUIRED");
  const physical=await request(app).post("/api/v1/cards/scan/confirm").set(auth()).send({payload:student2Qr}).expect(200);expect(physical.body.data.removedFromWaitingList).toBe(true);
 });
 it("records scan attendance once and removes card from first-scan pending",async()=>{
  const first=await request(app).post("/api/v1/attendance/scan").set(auth()).send({sessionId:session,credential:qrToken,idempotencyKey:"p4-attendance-0001",status:"PRESENT"}).expect(200);attendanceId=first.body.data.record.id;expect(first.body.data.duplicate).toBe(false);
  const dup=await request(app).post("/api/v1/attendance/scan").set(auth()).send({sessionId:session,credential:qrToken,idempotencyKey:"p4-attendance-0002",status:"PRESENT"}).expect(200);expect(dup.body.data.duplicate).toBe(true);
  const pending=await request(app).get(`/api/v1/cards/pending-first-scan?placeId=${place}`).set(auth()).expect(200);expect(pending.body.data.some((x:any)=>x.student.id===student1)).toBe(false);const snap=await request(app).get(`/api/v1/groups/${group}/attendance-snapshot`).set(auth()).expect(200);expect(snap.body.data.lastAttendanceByStudent[student1].status).toBe("PRESENT");
 });
 it("requires explicit outside-group attendance exception without changing enrollment",async()=>{
  const denied=await request(app).post("/api/v1/attendance/manual").set(auth()).send({sessionId:session,studentId:student2,idempotencyKey:"p4-exception-0001",status:"PRESENT"});expect(denied.status).toBe(409);expect(denied.body.error.code).toBe("ATTENDANCE_EXCEPTION_REQUIRED");
  const allowed=await request(app).post("/api/v1/attendance/manual").set(auth()).send({sessionId:session,studentId:student2,idempotencyKey:"p4-exception-0002",status:"PRESENT",allowException:true,exceptionReason:"Guest attendance approved"}).expect(200);expect(allowed.body.data.exceptional).toBe(true);
  const ws=await request(app).get(`/api/v1/groups/${group}/workspace`).set(auth()).expect(200);expect(ws.body.data.students.some((x:any)=>x.id===student2)).toBe(false);
 });
 it("returns a monthly group attendance matrix with roster and exceptional attendance",async()=>{
  const matrix=await request(app).get(`/api/v1/attendance/groups/${group}/matrix?month=2026-09`).set(auth()).expect(200);
  expect(matrix.body.data.month).toBe("2026-09");expect(matrix.body.data.sessions.some((x:any)=>x.id===session)).toBe(true);
  expect(matrix.body.data.students.some((x:any)=>x.id===student1)).toBe(true);expect(matrix.body.data.students.some((x:any)=>x.id===student2)).toBe(true);
  expect(matrix.body.data.records.some((x:any)=>x.sessionId===session&&x.studentId===student1&&x.status==="PRESENT"&&!x.voidedAt)).toBe(true);
  expect(matrix.body.data.records.some((x:any)=>x.sessionId===session&&x.studentId===student2&&x.exceptional===true)).toBe(true);
 });
 it("supports attendance cancellation with optimistic version",async()=>{
  const list=await request(app).get(`/api/v1/attendance/sessions/${session}`).set(auth()).expect(200);const record=list.body.data.records.find((x:any)=>x.id===attendanceId);expect(record.cancelled).toBe(false);
  await request(app).post(`/api/v1/attendance/${attendanceId}/cancel`).set(auth()).send({reason:"wrong scan",expectedVersion:record.version}).expect(200);const snap=await request(app).get(`/api/v1/groups/${group}/attendance-snapshot`).set(auth()).expect(200);expect(snap.body.data.lastAttendanceByStudent[student1]).toBeUndefined();
  const matrix=await request(app).get(`/api/v1/attendance/groups/${group}/matrix?month=2026-09`).set(auth()).expect(200);const cancelled=matrix.body.data.records.find((x:any)=>x.id===attendanceId);expect(cancelled.voidedAt).toBeTruthy();expect(cancelled.voidReason).toBe("wrong scan");
 });
 it("creates assessment in group workspace; scan identifies only; explicit save records grade",async()=>{
  const a=await request(app).post(`/api/v1/groups/${group}/assessments`).set(auth()).send({title:"September Quiz",assessmentType:"QUIZ",maxScore:20,assessmentDate:"2026-09-11T10:00:00.000Z"}).expect(201);assessment=a.body.data.id;
  const scan=await request(app).post(`/api/v1/academics/assessments/${assessment}/scan`).set(auth()).send({credential:qrToken}).expect(200);expect(scan.body.data.student.id).toBe(student1);expect(scan.body.data.saved).toBe(false);expect(scan.body.data.existingResult).toBeNull();
  await request(app).put(`/api/v1/academics/assessments/${assessment}/results`).set(auth()).send({results:[{studentId:student1,score:18,note:"Good"}]}).expect(200);
  const results=await request(app).get(`/api/v1/academics/assessments/${assessment}/results`).set(auth()).expect(200);const row=results.body.data.students.find((x:any)=>x.student.id===student1);expect(row.result.score).toBe(18);
  const ws=await request(app).get(`/api/v1/groups/${group}/workspace`).set(auth()).expect(200);expect(ws.body.data.assessments.some((x:any)=>x.id===assessment&&x.title==="September Quiz")).toBe(true);const snap=await request(app).get(`/api/v1/groups/${group}/grade-snapshot`).set(auth()).expect(200);expect(snap.body.data.latestGradeByStudent[student1]).toMatchObject({title:"September Quiz",score:18,maxScore:20});
  const second=await request(app).post(`/api/v1/groups/${group}/assessments`).set(auth()).send({title:"Second Quiz",assessmentType:"QUIZ",maxScore:10,assessmentDate:"2026-09-12T10:00:00.000Z"}).expect(201);
  const matrixBefore=await request(app).get(`/api/v1/academics/groups/${group}/matrix`).set(auth()).expect(200);expect(matrixBefore.body.data.assessments.map((x:any)=>x.id)).toEqual([second.body.data.id,assessment]);expect(matrixBefore.body.data.students.map((x:any)=>x.id)).toContain(student1);expect(matrixBefore.body.data.students.map((x:any)=>x.id)).not.toContain(student2);expect(matrixBefore.body.data.records.find((x:any)=>x.assessmentId===assessment&&x.studentId===student1).score).toBe(18);
  const batch=await request(app).put(`/api/v1/academics/groups/${group}/results`).set(auth()).send({results:[{assessmentId:assessment,studentId:student1,score:19},{assessmentId:second.body.data.id,studentId:student1,score:8}]}).expect(200);expect(batch.body.data.count).toBe(2);
  const matrixAfter=await request(app).get(`/api/v1/academics/groups/${group}/matrix`).set(auth()).expect(200);expect(matrixAfter.body.data.records.find((x:any)=>x.assessmentId===assessment&&x.studentId===student1).score).toBe(19);expect(matrixAfter.body.data.records.find((x:any)=>x.assessmentId===second.body.data.id&&x.studentId===student1).score).toBe(8);
  const invalid=await request(app).put(`/api/v1/academics/groups/${group}/results`).set(auth()).send({results:[{assessmentId:assessment,studentId:student1,score:17},{assessmentId:second.body.data.id,studentId:student1,score:99}]});expect(invalid.status).toBe(409);expect(invalid.body.error.code).toBe("GRADE_SCORE_INVALID");
  const afterInvalid=await request(app).get(`/api/v1/academics/groups/${group}/matrix`).set(auth()).expect(200);expect(afterInvalid.body.data.records.find((x:any)=>x.assessmentId===assessment&&x.studentId===student1).score).toBe(19);expect(afterInvalid.body.data.records.find((x:any)=>x.assessmentId===second.body.data.id&&x.studentId===student1).score).toBe(8);
 });
 it("blocks operational services for pending-payment students",async()=>{
  const r=await request(app).post(`/api/v1/groups/${group}/students/${pendingStudent}`).set(auth()).expect(200);expect(r.body.data.enrolled).toBe(true);
  const grade=await request(app).put(`/api/v1/academics/assessments/${assessment}/results`).set(auth()).send({results:[{studentId:pendingStudent,score:10}]});expect(grade.status).toBe(409);expect(grade.body.error.code).toBe("STUDENT_SERVICE_PENDING_PAYMENT");
  const attendance=await request(app).post("/api/v1/attendance/manual").set(auth()).send({sessionId:session,studentId:pendingStudent,idempotencyKey:"p4-pending-0001",status:"PRESENT"});expect(attendance.status).toBe(409);expect(attendance.body.error.code).toBe("STUDENT_SERVICE_PENDING_PAYMENT");
 });
});
afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
