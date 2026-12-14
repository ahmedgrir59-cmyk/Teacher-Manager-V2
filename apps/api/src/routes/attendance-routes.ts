import { createHash, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { attendanceExceptionDecision, KeyedSerialExecutor, localDateTimeToUtc, localDayBoundsUtc, localInfo } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPermission, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { conflict, HttpError, notFound } from "../http-error.js";
import { assertOperationalStudent, confirmSuccessfulCardScan, identifyStudent } from "../student-identification.js";
import { cancelPerSessionChargesForAttendance } from "../finance/finance-service.js";
import { closeOpenAttendanceSession } from "../attendance-session-service.js";

export const attendanceRouter = Router();
attendanceRouter.use(requireAuth);
attendanceRouter.use("/attendance",(_req,_res,next)=>{try{assertLicensedFeature("attendance");next();}catch(e){next(e);}});
const serial = new KeyedSerialExecutor();
const statusSchema = z.enum(["PRESENT", "LATE"]).default("PRESENT");
const idempotencyKey = z.string().trim().min(8).max(120);

function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function loadSession(sessionId: string) {
  const session = await getPrisma().scheduledSession.findUnique({ where: { id: sessionId }, include: { group: true, place: true } });
  if (!session) throw notFound("SESSION_NOT_FOUND", "الحصة غير موجودة");
  if (session.status === "CANCELLED") throw conflict("SESSION_CANCELLED", "لا يمكن تسجيل حضور لحصة ملغاة");
  return session;
}

async function rosterDecision(auth: any, session: any, student: any, allowException: boolean, reason?: string) {
  const prisma = getPrisma();
  const roster = await prisma.groupMembershipPeriod.findFirst({ where: { groupId: session.groupId, studentId: student.id, enrolledAt: { lte: session.scheduledStart }, OR: [{ leftAt: null }, { leftAt: { gt: session.scheduledStart } }] } });
  const inRoster = Boolean(roster);
  if (!inRoster && !allowException) {
    const registered = await prisma.groupMembership.findMany({ where: { studentId: student.id, leftAt: null }, include: { group: true } });
    throw new HttpError(409, "ATTENDANCE_EXCEPTION_REQUIRED", "الطالب غير مسجل في مجموعة الحصة. يلزم قرار حضور استثنائي.", {
      currentGroup: { id: session.group.id, name: session.group.name },
      registeredGroups: registered.map((x) => ({ id: x.group.id, name: x.group.name, placeId: x.group.placeId }))
    });
  }
  if (!inRoster) assertPermission(auth, "ATTENDANCE_EXCEPTION");
  try { return attendanceExceptionDecision({ inRoster, allowException, reason: reason ?? null }); }
  catch { throw conflict("ATTENDANCE_EXCEPTION_REASON_REQUIRED", "يلزم سبب واضح للحضور الاستثنائي"); }
}

async function recordAttendance(input: {
  auth: any; session: any; student: any; status: "PRESENT" | "LATE"; source: "SCAN" | "MANUAL";
  idempotencyKey: string; exceptional: boolean; exceptionReason: string | null;
}) {
  const prisma = getPrisma();
  const hash = requestHash({ operation: input.source, sessionId: input.session.id, studentId: input.student.id, status: input.status, exceptional: input.exceptional, exceptionReason: input.exceptionReason });
  return serial.run(`idempotency:${input.idempotencyKey}`, () => serial.run(`attendance:${input.session.id}:${input.student.id}`, async () => {
    const priorRequest = await prisma.attendanceRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (priorRequest) {
      if (priorRequest.requestHash !== hash) throw conflict("IDEMPOTENCY_KEY_REUSED", "مفتاح العملية مستخدم لطلب مختلف");
      const replay = priorRequest.attendanceRecordId ? await prisma.attendanceRecord.findUnique({ where: { id: priorRequest.attendanceRecordId }, include: { student: true } }) : null;
      if (replay) return { record: replay, duplicate: false, idempotentReplay: true };
    }
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.attendanceRecord.findUnique({ where: { sessionId_studentId: { sessionId: input.session.id, studentId: input.student.id } } });
      let record: any; let duplicate = false;
      if (existing && !existing.voidedAt && existing.status === "ABSENT" && existing.source === "AUTO_CLOSE") {
        record = await tx.attendanceRecord.update({ where: { id: existing.id }, data: { status: input.status, source: input.source, exceptional: input.exceptional, exceptionReason: input.exceptionReason, idempotencyKey: input.idempotencyKey, occurredAt: new Date(), version: { increment: 1 } } });
      } else if (existing && !existing.voidedAt) { record = existing; duplicate = true; }
      else if (existing) {
        record = await tx.attendanceRecord.update({ where: { id: existing.id }, data: { status: input.status, source: input.source, exceptional: input.exceptional, exceptionReason: input.exceptionReason, idempotencyKey: input.idempotencyKey, occurredAt: new Date(), voidedAt: null, voidReason: null, version: { increment: 1 } } });
      } else {
        record = await tx.attendanceRecord.create({ data: { id: randomUUID(), sessionId: input.session.id, studentId: input.student.id, status: input.status, source: input.source, exceptional: input.exceptional, exceptionReason: input.exceptionReason, idempotencyKey: input.idempotencyKey } });
      }
      await tx.attendanceRequest.create({ data: { id: randomUUID(), idempotencyKey: input.idempotencyKey, operation: input.source, sessionId: input.session.id, studentId: input.student.id, requestHash: hash, attendanceRecordId: record.id } });
      return { record, duplicate, idempotentReplay: false };
    });
    await audit(input.auth.user.id, result.duplicate ? "ATTENDANCE_DUPLICATE" : "ATTENDANCE_RECORDED", "STUDENT", input.student.id, input.session.placeId, { sessionId: input.session.id, status: input.status, source: input.source, exceptional: input.exceptional, attendanceRecordId: result.record.id });
    return result;
  }));
}


const monthSchema=z.string().regex(/^\d{4}-\d{2}$/);
const nextMonthKey=(month:string)=>{const [year,part]=month.split("-").map(Number),d=new Date(Date.UTC(year!,part!,1));return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,"0")}`;};

attendanceRouter.get("/attendance/groups/:groupId/matrix",async(req,res)=>{
  const auth=req.auth!,month=monthSchema.parse(String(req.query.month??"")),prisma=getPrisma();
  const group=await prisma.studyGroup.findUnique({where:{id:req.params.groupId},include:{place:true}});
  if(!group)throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة");
  assertPlaceView(auth,"ATTENDANCE_VIEW",group.placeId);
  const startKey=`${month}-01`,endKey=`${nextMonthKey(month)}-01`,rangeStart=localDateTimeToUtc(startKey,0),rangeEnd=localDateTimeToUtc(endKey,0);
  const [sessions,periods]=await Promise.all([
    prisma.scheduledSession.findMany({where:{groupId:group.id,scheduledStart:{gte:rangeStart,lt:rangeEnd},status:{not:"CANCELLED"}},orderBy:{scheduledStart:"asc"}}),
    prisma.groupMembershipPeriod.findMany({where:{groupId:group.id,enrolledAt:{lt:rangeEnd},OR:[{leftAt:null},{leftAt:{gte:rangeStart}}]},include:{student:true}}),
  ]);
  const sessionIds=sessions.map(row=>row.id),records=sessionIds.length?await prisma.attendanceRecord.findMany({where:{sessionId:{in:sessionIds}},include:{student:true},orderBy:{occurredAt:"asc"}}):[];
  const students=new Map<string,any>();
  for(const period of periods)students.set(period.studentId,period.student);
  for(const record of records)students.set(record.studentId,record.student);
  const studentRows=[...students.values()].map(student=>({id:student.id,fullName:student.fullName,studentCode:student.studentCode,gradeLevel:student.gradeLevel,serviceStatus:student.serviceStatus})).sort((a,b)=>String(a.fullName).localeCompare(String(b.fullName),"ar"));
  res.json({data:{group:{id:group.id,name:group.name,placeId:group.placeId},month,sessions:sessions.map(row=>({id:row.id,title:row.title,scheduledStart:row.scheduledStart,scheduledEnd:row.scheduledEnd,status:row.status,sessionType:row.sessionType,version:row.version})),students:studentRows,records:records.map(row=>({id:row.id,sessionId:row.sessionId,studentId:row.studentId,status:row.status,source:row.source,exceptional:row.exceptional,exceptionReason:row.exceptionReason,occurredAt:row.occurredAt,voidedAt:row.voidedAt,voidReason:row.voidReason,version:row.version}))}});
});

attendanceRouter.get("/attendance/today-summary",async(req,res)=>{
  const auth=req.auth!,q=z.object({placeId:z.string().uuid()}).parse(req.query);
  assertPlaceView(auth,"ATTENDANCE_VIEW",q.placeId);
  const prisma=getPrisma(),date=localInfo(new Date()).dateKey,{start,end}=localDayBoundsUtc(date);
  const rows=await prisma.attendanceRecord.findMany({where:{status:"ABSENT",voidedAt:null,session:{placeId:q.placeId,scheduledStart:{gte:start,lt:end},status:{not:"CANCELLED"}}},include:{student:{select:{id:true,fullName:true,studentCode:true}},session:{select:{id:true,title:true,scheduledStart:true,scheduledEnd:true,group:{select:{id:true,name:true}}}}},orderBy:{occurredAt:"asc"}});
  const uniqueAbsentStudents=new Set(rows.map(row=>row.studentId)).size;
  res.json({data:{date,absenceCount:rows.length,uniqueAbsentStudents,items:rows.map(row=>({attendanceRecordId:row.id,student:row.student,session:{id:row.session.id,title:row.session.title,scheduledStart:row.session.scheduledStart,scheduledEnd:row.session.scheduledEnd},group:row.session.group}))}});
});

attendanceRouter.post("/attendance/scan", async (req, res) => {
  const auth = req.auth!;
  const body = z.object({ sessionId: z.string().uuid(), credential: z.string().trim().min(1).max(300), status: statusSchema, idempotencyKey, allowException: z.boolean().default(false), exceptionReason: z.string().trim().max(500).optional() }).parse(req.body);
  const session = await loadSession(body.sessionId); assertPlaceMutation(auth, "ATTENDANCE_RECORD", session.placeId);
  const identified = await identifyStudent(body.credential); assertOperationalStudent(identified.student);
  const decision = await rosterDecision(auth, session, identified.student, body.allowException, body.exceptionReason);
  const outcome = await recordAttendance({ auth, session, student: identified.student, status: body.status, source: "SCAN", idempotencyKey: body.idempotencyKey, exceptional: decision.exceptional, exceptionReason: decision.reason });
  await confirmSuccessfulCardScan(identified.credentialId);
  res.json({ data: { ...outcome, student: { id: identified.student.id, fullName: identified.student.fullName, studentCode: identified.student.studentCode }, exceptional: decision.exceptional } });
});

attendanceRouter.post("/attendance/manual", async (req, res) => {
  const auth = req.auth!;
  const body = z.object({ sessionId: z.string().uuid(), studentId: z.string().uuid(), status: statusSchema, idempotencyKey, allowException: z.boolean().default(false), exceptionReason: z.string().trim().max(500).optional() }).parse(req.body);
  const session = await loadSession(body.sessionId); assertPlaceMutation(auth, "ATTENDANCE_RECORD", session.placeId);
  const student = await getPrisma().student.findUnique({ where: { id: body.studentId } }); if (!student) throw notFound("STUDENT_NOT_FOUND", "الطالب غير موجود"); assertOperationalStudent(student);
  const decision = await rosterDecision(auth, session, student, body.allowException, body.exceptionReason);
  const outcome = await recordAttendance({ auth, session, student, status: body.status, source: "MANUAL", idempotencyKey: body.idempotencyKey, exceptional: decision.exceptional, exceptionReason: decision.reason });
  res.json({ data: { ...outcome, student: { id: student.id, fullName: student.fullName, studentCode: student.studentCode }, exceptional: decision.exceptional } });
});

attendanceRouter.get("/attendance/sessions/:sessionId", async (req, res) => {
  const auth = req.auth!, session = await loadSession(req.params.sessionId); assertPlaceView(auth, "ATTENDANCE_VIEW", session.placeId);
  const prisma=getPrisma();
  const [rows,periods]=await Promise.all([
    prisma.attendanceRecord.findMany({ where: { sessionId: session.id }, include: { student: true }, orderBy: { occurredAt: "asc" } }),
    prisma.groupMembershipPeriod.findMany({where:{groupId:session.groupId,enrolledAt:{lte:session.scheduledStart},OR:[{leftAt:null},{leftAt:{gt:session.scheduledStart}}]},include:{student:true},orderBy:{student:{fullName:"asc"}}}),
  ]);
  const recordByStudent=new Map(rows.map(r=>[r.studentId,r]));const rosterMap=new Map<string,any>();for(const period of periods)rosterMap.set(period.studentId,{...period.student,attendance:recordByStudent.get(period.studentId)??null});
  res.json({ data: { session, roster:[...rosterMap.values()], records: rows.map((r) => ({ ...r, cancelled: Boolean(r.voidedAt) })) } });
});


attendanceRouter.post("/attendance/sessions/:sessionId/mark-unrecorded-present",async(req,res)=>{
  const auth=req.auth!,session=await loadSession(req.params.sessionId);assertPlaceMutation(auth,"ATTENDANCE_RECORD",session.placeId);
  if(session.status!=="OPEN")throw conflict("SESSION_NOT_OPEN","الحصة ليست مفتوحة لتسجيل الحضور");
  return serial.run(`attendance-bulk-present:${session.id}`,async()=>{
    const prisma=getPrisma(),fresh=await prisma.scheduledSession.findUnique({where:{id:session.id}});
    if(!fresh)throw notFound("SESSION_NOT_FOUND","الحصة غير موجودة");
    if(fresh.status!=="OPEN")throw conflict("SESSION_NOT_OPEN","الحصة ليست مفتوحة لتسجيل الحضور");
    const periods=await prisma.groupMembershipPeriod.findMany({where:{groupId:session.groupId,enrolledAt:{lte:session.scheduledStart},OR:[{leftAt:null},{leftAt:{gt:session.scheduledStart}}]},include:{student:true}});
    const eligible=[...new Map(periods.map(p=>[p.studentId,p.student])).values()].filter(student=>student.serviceStatus==="ACTIVE"||student.serviceStatus==="GRACE");
    let recorded=0,alreadyRecorded=0;
    for(const student of eligible){
      const existing=await prisma.attendanceRecord.findUnique({where:{sessionId_studentId:{sessionId:session.id,studentId:student.id}}});
      if(existing&&!existing.voidedAt){alreadyRecorded++;continue;}
      const outcome=await recordAttendance({auth,session,student,status:"PRESENT",source:"MANUAL",idempotencyKey:`bulk-present:${session.id}:${student.id}`,exceptional:false,exceptionReason:null});
      if(outcome.duplicate)alreadyRecorded++;else recorded++;
    }
    await audit(auth.user.id,"ATTENDANCE_BULK_PRESENT","GROUP",session.groupId,session.placeId,{sessionId:session.id,eligibleStudents:eligible.length,recorded,alreadyRecorded});
    res.json({data:{sessionId:session.id,eligibleStudents:eligible.length,recorded,alreadyRecorded}});
  });
});

attendanceRouter.post("/attendance/sessions/:sessionId/close",async(req,res)=>{
  const auth=req.auth!,session=await loadSession(req.params.sessionId);assertPlaceMutation(auth,"ATTENDANCE_RECORD",session.placeId);
  if(session.status!=="OPEN"){if(session.status==="COMPLETED")throw conflict("SESSION_ALREADY_CLOSED","تم إنهاء هذه الحصة بالفعل");throw conflict("SESSION_NOT_OPEN","الحصة ليست مفتوحة الآن");}
  const result=await closeOpenAttendanceSession({sessionId:session.id,actorId:auth.user.id,reason:"USER_CLOSE"});
  res.json({data:result});
});

attendanceRouter.post("/attendance/:recordId/cancel", async (req, res) => {
  const auth = req.auth!, body = z.object({ reason: z.string().trim().min(3).max(500), expectedVersion: z.number().int().min(1) }).parse(req.body), prisma = getPrisma();
  const record = await prisma.attendanceRecord.findUnique({ where: { id: req.params.recordId }, include: { session: true } }); if (!record) throw notFound("ATTENDANCE_NOT_FOUND", "سجل الحضور غير موجود");
  assertPlaceMutation(auth, "ATTENDANCE_CANCEL", record.session.placeId); if (record.version !== body.expectedVersion) throw conflict("VERSION_CONFLICT", "تم تعديل سجل الحضور بواسطة مستخدم آخر");
  if (!record.voidedAt) { await prisma.attendanceRecord.update({ where: { id: record.id }, data: { voidedAt: new Date(), voidReason: body.reason, version: { increment: 1 } } }); await cancelPerSessionChargesForAttendance({attendanceRecordId:record.id,studentId:record.studentId,sessionId:record.sessionId,actorId:auth.user.id,reason:body.reason}); }
  await audit(auth.user.id, "ATTENDANCE_CANCELLED", "STUDENT", record.studentId, record.session.placeId, { attendanceRecordId: record.id, sessionId: record.sessionId, reason: body.reason, previousStatus: record.status, previousSource: record.source, previousVersion: record.version, exceptional: record.exceptional });
  res.json({ data: { id: record.id, cancelled: true, reason: body.reason } });
});
