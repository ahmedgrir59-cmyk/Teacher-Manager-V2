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
const dir=mkdtempSync(join(tmpdir(),"tm-v2-p3-"));
const dbPath=join(dir,"phase3.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});
const app=createApp({entitlement:{licenseId:"TM-TEST",deviceId:"DEV-TEST",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:1,graceStudentSlots:1,entitlementVersion:1,features:{students:true,groups:true,scheduling:true}}});
let sessionCookie="",place1="",place2="",student1="",student1Version=1,group1="",groupVersion=1,groupStudent="",scheduleRuleId="",scheduleRuleVersion=1;
const auth=()=>({Cookie:sessionCookie});

describe("Phase 3 integrated local operations",()=>{
 beforeAll(async()=>{
   await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner@test.local",password:"VeryStrong123"}).expect(201);
   const login=await request(app).post("/api/v1/auth/login").send({email:"owner@test.local",password:"VeryStrong123"}).expect(200); const setCookie=login.headers["set-cookie"];sessionCookie=Array.isArray(setCookie)?((setCookie[0]??"").split(";")[0]??""):(typeof setCookie==="string"?(setCookie.split(";")[0]??""):"");if(!sessionCookie)throw new Error("TEST_SESSION_COOKIE_MISSING");
   const p1=await request(app).post("/api/v1/places").set(auth()).send({name:"Main Center"}).expect(201);place1=p1.body.data.id;
   const p2=await request(app).post("/api/v1/places").set(auth()).send({name:"Second Center"}).expect(201);place2=p2.body.data.id;
   await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place1}).expect(200);
 });
 it("registers students pending and explicitly assigns service slots without reusing archived capacity",async()=>{
   const a=await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:"Student One",guardianName:"Parent One",guardianPhone:"01000000001"}).expect(201);
   const b=await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:"Student Two"}).expect(201);
   const c=await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:"Student Three"}).expect(201);
   expect([a.body.data.serviceStatus,b.body.data.serviceStatus,c.body.data.serviceStatus]).toEqual(["PENDING_PAYMENT","PENDING_PAYMENT","PENDING_PAYMENT"]);
   expect([a.body.data.serviceSlotOrdinal,b.body.data.serviceSlotOrdinal,c.body.data.serviceSlotOrdinal]).toEqual([null,null,null]);

   const activation=await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[c.body.data.id,b.body.data.id]}).expect(200);
   expect(activation.body.data.activatedCount).toBe(2);
   expect(activation.body.data.students.map((s:any)=>[s.id,s.serviceSlotOrdinal,s.serviceStatus])).toEqual([[c.body.data.id,1,"ACTIVE"],[b.body.data.id,2,"GRACE"]]);
   student1=c.body.data.id;student1Version=activation.body.data.students[0].version;

   const capacity=await request(app).get("/api/v1/students/service-capacity").set(auth()).expect(200);
   expect(capacity.body.data).toMatchObject({paidStudentSlots:1,graceStudentSlots:1,totalStudentSlots:2,assignedSlots:2,highestAssignedSlot:2,availableSlots:0,waitingActiveStudents:1});

   const ar=await request(app).post(`/api/v1/students/${student1}/archive`).set(auth()).send({reason:"left center",expectedVersion:student1Version}).expect(200);expect(ar.body.data.slotReleased).toBe(false);
   const archived=await request(app).get(`/api/v1/students/${student1}`).set(auth()).expect(200);expect(archived.body.data.serviceSlotOrdinal).toBe(1);

   const d=await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:"Student Four"}).expect(201);expect(d.body.data.activationOrdinal).toBe(4);expect(d.body.data.serviceStatus).toBe("PENDING_PAYMENT");expect(d.body.data.serviceSlotOrdinal).toBeNull();
   const overflow=await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[a.body.data.id,d.body.data.id]}).expect(409);expect(overflow.body.error.code).toBe("STUDENT_SERVICE_CAPACITY_EXCEEDED");
   const aAfter=await request(app).get(`/api/v1/students/${a.body.data.id}`).set(auth()).expect(200);const dAfter=await request(app).get(`/api/v1/students/${d.body.data.id}`).set(auth()).expect(200);expect(aAfter.body.data.serviceSlotOrdinal).toBeNull();expect(dAfter.body.data.serviceSlotOrdinal).toBeNull();
   const capacityAfter=await request(app).get("/api/v1/students/service-capacity").set(auth()).expect(200);expect(capacityAfter.body.data).toMatchObject({assignedSlots:2,highestAssignedSlot:2,availableSlots:0,waitingActiveStudents:2});
 });
 it("blocks operational mutation outside the active place",async()=>{await request(app).post("/api/v1/students").set(auth()).send({placeId:place2,fullName:"Wrong Place"}).expect(403);});
 it("creates group workspace, membership and recurring schedule",async()=>{
   const activeStudent=await request(app).post("/api/v1/students").set(auth()).send({placeId:place1,fullName:"Group Student"}).expect(201); groupStudent=activeStudent.body.data.id;
   const g=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Saturday Group",educationStage:"PREPARATORY",gradeLevel:"الصف الثاني الإعدادي",academicYear:"2026/2027",scheduleMode:"FIXED",capacity:20,schedules:[{weekday:6,localStartMinutes:600,durationMinutes:90,startsOn:"2026-09-01",endsOn:"2026-12-31"}]}).expect(201); group1=g.body.data.id; groupVersion=g.body.data.version; scheduleRuleId=g.body.data.scheduleRules[0].id; scheduleRuleVersion=g.body.data.scheduleRules[0].version;expect(g.body.data.educationStage).toBe("PREPARATORY");expect(g.body.data.gradeLevel).toBe("الصف الثاني الإعدادي");expect(g.body.data.academicYear).toBe("2026/2027");expect(g.body.data.scheduleMode).toBe("FIXED");
   await request(app).post(`/api/v1/groups/${group1}/students/${groupStudent}`).set(auth()).expect(200);
   const ws=await request(app).get(`/api/v1/groups/${group1}/workspace`).set(auth()).expect(200);expect(ws.body.data.students.some((s:any)=>s.id===groupStudent)).toBe(true);
   const tt=await request(app).get("/api/v1/scheduling/timetable?weekStart=2026-09-12").set(auth()).expect(200);expect(tt.body.data.cards.some((c:any)=>c.group.id===group1)).toBe(true);
   const mid=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Midweek Projection Group",scheduleMode:"FIXED",capacity:20,schedules:[{weekday:0,localStartMinutes:1380,durationMinutes:45,startsOn:"2026-09-15",endsOn:"2026-12-31"}]}).expect(201);
   await request(app).post("/api/v1/scheduling/one-off").set(auth()).send({groupId:mid.body.data.id,scheduledStart:"2026-09-17T20:00:00.000Z",scheduledEnd:"2026-09-17T20:30:00.000Z",title:"Archived visibility check"}).expect(201);
   const projected=await request(app).get("/api/v1/scheduling/timetable?weekStart=2026-09-12").set(auth()).expect(200);expect(projected.body.data.cards.some((c:any)=>c.group.id===mid.body.data.id&&c.kind==="RECURRING"&&c.date==="2026-09-13")).toBe(true);
   await request(app).post(`/api/v1/groups/${mid.body.data.id}/archive`).set(auth()).send({reason:"projection test complete",expectedVersion:mid.body.data.version}).expect(200);
   const afterArchive=await request(app).get("/api/v1/scheduling/timetable?weekStart=2026-09-12").set(auth()).expect(200);expect(afterArchive.body.data.cards.some((c:any)=>c.group.id===mid.body.data.id)).toBe(false);
 });
 it("rejects overlapping recurring schedule for the same teacher",async()=>{const r=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Conflict Group",schedules:[{weekday:6,localStartMinutes:630,durationMinutes:60,startsOn:"2026-09-01",endsOn:"2026-12-31"}]});expect(r.status).toBe(409);expect(r.body.error.code).toBe("TEACHER_SCHEDULE_CONFLICT");});
 it("validates stage-grade pairs and accepts independent schedules across all seven weekdays",async()=>{
   const bad=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Bad Academic Pair",educationStage:"PRIMARY",gradeLevel:"الصف الأول الثانوي",scheduleMode:"FLEXIBLE"});expect(bad.status).toBe(400);expect(bad.body.error.code).toBe("GROUP_STAGE_GRADE_MISMATCH");
   const schedules=Array.from({length:7},(_,weekday)=>({weekday,localStartMinutes:300+weekday*30,durationMinutes:45+weekday*5,startsOn:"2026-09-01",endsOn:"2026-12-31"}));
   const multi=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Seven Day Group",educationStage:"SECONDARY",gradeLevel:"الصف الأول الثانوي",scheduleMode:"FIXED",schedules}).expect(201);
   expect(multi.body.data.scheduleRules.map((r:any)=>[r.weekday,r.localStartMinutes,r.durationMinutes])).toEqual(schedules.map(r=>[r.weekday,r.localStartMinutes,r.durationMinutes]));
   const invalidFlexible=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Invalid Flexible Rules",scheduleMode:"FLEXIBLE",schedules:[{weekday:1,localStartMinutes:1200,durationMinutes:45,startsOn:"2026-09-01",endsOn:"2026-12-31"}]});expect(invalidFlexible.status).toBe(400);expect(invalidFlexible.body.error.code).toBe("FLEXIBLE_GROUP_RECURRING_SCHEDULE");
   const flexible=await request(app).post("/api/v1/groups").set(auth()).send({placeId:place1,name:"Flexible Group",scheduleMode:"FLEXIBLE"}).expect(201);
   const recurringOnFlexible=await request(app).post(`/api/v1/groups/${flexible.body.data.id}/schedules`).set(auth()).send({weekday:1,localStartMinutes:1200,durationMinutes:45,startsOn:"2026-09-01",endsOn:"2026-12-31"});expect(recurringOnFlexible.status).toBe(409);expect(recurringOnFlexible.body.error.code).toBe("GROUP_SCHEDULE_MODE_CONFLICT");
 });
 it("edits a recurring schedule with optimistic concurrency",async()=>{
   const updated=await request(app).patch(`/api/v1/groups/${group1}/schedules/${scheduleRuleId}`).set(auth()).send({localStartMinutes:780,reason:"time changed",expectedVersion:scheduleRuleVersion}).expect(200);
   expect(updated.body.data.localStartMinutes).toBe(780);expect(updated.body.data.version).toBe(scheduleRuleVersion+1);scheduleRuleVersion=updated.body.data.version;
   const stale=await request(app).patch(`/api/v1/groups/${group1}/schedules/${scheduleRuleId}`).set(auth()).send({localStartMinutes:800,reason:"stale update",expectedVersion:1});expect(stale.status).toBe(409);expect(stale.body.error.code).toBe("VERSION_CONFLICT");
 });
 it("edits group data and current weekly schedule without recreating unchanged rules",async()=>{
   const synced=await request(app).patch(`/api/v1/groups/${group1}`).set(auth()).send({name:"Saturday Group Updated",scheduleMode:"FIXED",expectedVersion:groupVersion,schedules:[{id:scheduleRuleId,expectedVersion:scheduleRuleVersion,active:true,weekday:6,localStartMinutes:780,durationMinutes:90,startsOn:"2026-09-01",endsOn:"2026-12-31"},{active:true,weekday:0,localStartMinutes:1200,durationMinutes:60,startsOn:"2026-09-15",endsOn:"2026-12-31"}]}).expect(200);
   expect(synced.body.data.name).toBe("Saturday Group Updated");expect(synced.body.data.scheduleRules).toHaveLength(2);
   const preserved=synced.body.data.scheduleRules.find((r:any)=>r.id===scheduleRuleId);expect(preserved.version).toBe(scheduleRuleVersion);expect(preserved.localStartMinutes).toBe(780);
   const added=synced.body.data.scheduleRules.find((r:any)=>r.id!==scheduleRuleId);expect(added.weekday).toBe(0);groupVersion=synced.body.data.version;
   const removed=await request(app).patch(`/api/v1/groups/${group1}`).set(auth()).send({expectedVersion:groupVersion,schedules:[{id:scheduleRuleId,expectedVersion:scheduleRuleVersion,active:true,weekday:6,localStartMinutes:780,durationMinutes:90,startsOn:"2026-09-01",endsOn:"2026-12-31"},{id:added.id,expectedVersion:added.version,active:false,weekday:0,localStartMinutes:1200,durationMinutes:60,startsOn:"2026-09-15",endsOn:"2026-12-31"}]}).expect(200);
   expect(removed.body.data.scheduleRules).toHaveLength(1);expect(removed.body.data.scheduleRules[0].id).toBe(scheduleRuleId);groupVersion=removed.body.data.version;
   expect(await getPrisma().groupScheduleRule.count({where:{id:added.id,status:"ARCHIVED"}})).toBe(1);
 });
 it("moves a group canonically with its enrolled student to an authorized target place",async()=>{
   const moved=await request(app).patch(`/api/v1/groups/${group1}`).set(auth()).send({placeId:place2,expectedVersion:groupVersion}).expect(200);
   expect(moved.body.data.placeId).toBe(place2);groupVersion=moved.body.data.version;
   const student=await request(app).get(`/api/v1/students/${groupStudent}`).set(auth()).expect(200);expect(student.body.data.placeId).toBe(place2);
   const workspace=await request(app).get(`/api/v1/groups/${group1}/workspace`).set(auth()).expect(200);expect(workspace.body.data.group.placeId).toBe(place2);
   const oldPlaceMutation=await request(app).post(`/api/v1/groups/${group1}/schedules`).set(auth()).send({weekday:0,localStartMinutes:600,durationMinutes:60,startsOn:"2026-09-01",endsOn:"2026-12-31"});expect(oldPlaceMutation.status).toBe(403);
   await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place2}).expect(200);
   const archived=await request(app).delete(`/api/v1/groups/${group1}/schedules/${scheduleRuleId}`).set(auth()).send({reason:"schedule changed",expectedVersion:scheduleRuleVersion}).expect(200);expect(archived.body.data.status).toBe("ARCHIVED");
 });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
