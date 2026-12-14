import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { localMonthBoundsUtc } from "@teacher-manager/domain";
import { assertLicensedFeature, assertPermission, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { getPrisma } from "../db.js";
import { loadStudentFinancePosition } from "../finance/finance-service.js";
import { conflict, notFound } from "../http-error.js";
import { buildStudentReport } from "../reports/report-service.js";
import { computeReportScheduleNextRunAt, runReportScheduleNow } from "../reports/scheduled-report-service.js";

export const reportRouter=Router();reportRouter.use(requireAuth);reportRouter.use("/reports",(_req,_res,next)=>{try{assertLicensedFeature("reports");next();}catch(e){next(e);}});
reportRouter.get("/reports/students/:id",async(req,res)=>{const auth=req.auth!,prisma=getPrisma(),student=await prisma.student.findUnique({where:{id:req.params.id}});if(!student)throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود");assertPlaceView(auth,"REPORTS_VIEW",student.placeId);const q=z.object({from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}).parse(req.query);const period={...(q.from!==undefined?{from:q.from}:{}),...(q.to!==undefined?{to:q.to}:{})};const report=await buildStudentReport(student.id,period);res.json({data:report});});

reportRouter.get("/reports/unpaid",async(req,res)=>{const auth=req.auth!,placeId=String(req.query.placeId??"").trim(),prisma=getPrisma();assertPermission(auth,"REPORTS_VIEW");if(placeId)assertPlaceView(auth,"REPORTS_VIEW",placeId);const where:any={status:"ACTIVE"};if(placeId)where.placeId=placeId;else if(auth.user.role!=="OWNER")where.placeId={in:auth.accessiblePlaceIds};const students=await prisma.student.findMany({where,orderBy:{fullName:"asc"}});const rows=[];for(const s of students){const p=await loadStudentFinancePosition(s.id);if(p.summary.outstandingMinor>0)rows.push({id:s.id,studentCode:s.studentCode,fullName:s.fullName,placeId:s.placeId,outstandingMinor:p.summary.outstandingMinor,arrearsMinor:p.summary.arrearsMinor,unappliedCreditMinor:p.summary.unappliedCreditMinor});}res.json({data:rows});});

reportRouter.get("/reports/monthly",async(req,res)=>{const auth=req.auth!,q=z.object({month:z.string().regex(/^\d{4}-\d{2}$/),placeId:z.string().uuid().optional()}).parse(req.query),prisma=getPrisma();assertPermission(auth,"REPORTS_VIEW");if(q.placeId)assertPlaceView(auth,"REPORTS_VIEW",q.placeId);const instant=localMonthBoundsUtc(q.month);const dateStart=new Date(`${instant.startKey}T00:00:00.000Z`),dateEnd=new Date(`${instant.endKey}T00:00:00.000Z`);const placeFilter=q.placeId?{placeId:q.placeId}:auth.user.role==="OWNER"?{}:{placeId:{in:auth.accessiblePlaceIds}};const students=await prisma.student.findMany({where:placeFilter,select:{id:true}});const ids=students.map(s=>s.id);const attendance=await prisma.attendanceRecord.count({where:{studentId:{in:ids},voidedAt:null,session:{scheduledStart:{gte:instant.start,lt:instant.end}}}});const grades=await prisma.gradeRecord.count({where:{studentId:{in:ids},assessment:{assessmentDate:{gte:dateStart,lt:dateEnd}}}});const charges=await prisma.billingCharge.findMany({where:{studentId:{in:ids},dueDate:{gte:dateStart,lt:dateEnd}},include:{adjustments:true,allocations:{include:{payment:true}}}});const payments=await prisma.payment.findMany({where:{studentId:{in:ids},occurredAt:{gte:instant.start,lt:instant.end}}});const chargeMinor=charges.filter(c=>c.status!=="CANCELLED").reduce((s,c)=>s+c.amountMinor+c.adjustments.reduce((q,a)=>q+a.amountMinor,0),0);const paymentMinor=payments.filter(p=>p.status==="POSTED").reduce((s,p)=>s+p.amountMinor,0);const reversalMinor=payments.filter(p=>p.status==="REVERSED").reduce((s,p)=>s+p.amountMinor,0);let currentOutstanding=0,currentArrears=0;for(const id of ids){const p=await loadStudentFinancePosition(id);currentOutstanding+=p.summary.outstandingMinor;currentArrears+=p.summary.arrearsMinor;}res.json({data:{generatedAt:new Date().toISOString(),month:q.month,scope:{placeId:q.placeId??null,studentCount:ids.length},summaries:{attendance:{count:attendance},grades:{count:grades},charges:{count:charges.length,amountMinor:chargeMinor},payments:{count:payments.filter(p=>p.status==="POSTED").length,amountMinor:paymentMinor},reversals:{count:payments.filter(p=>p.status==="REVERSED").length,amountMinor:reversalMinor},currentRemaining:{amountMinor:currentOutstanding},currentArrears:{amountMinor:currentArrears}}}});});


const reportChannel=z.enum(["WHATSAPP","SMS","EMAIL"]);
const reportRecurrence=z.enum(["DAILY","WEEKLY","MONTHLY"]);
const reportAudience=z.enum(["ALL_ACTIVE_STUDENTS","SELECTED_STUDENTS"]);
const reportRecipient=z.enum(["GUARDIAN","STUDENT","BOTH"]);
const reportChannelRoute=z.object({channel:reportChannel,priority:z.number().int().min(1).max(3),enabled:z.boolean().default(true)});
const reportChannelRoutes=z.array(reportChannelRoute).min(1).max(3).superRefine((rows,ctx)=>{const channels=new Set<string>(),priorities=new Set<number>();for(const row of rows){if(channels.has(row.channel))ctx.addIssue({code:"custom",message:"REPORT_CHANNEL_DUPLICATE"});channels.add(row.channel);if(priorities.has(row.priority))ctx.addIssue({code:"custom",message:"REPORT_PRIORITY_DUPLICATE"});priorities.add(row.priority);}});
const reportStudentIds=z.array(z.string().uuid()).max(1000).default([]);
function validateScheduleShape(value:{recurrence:"DAILY"|"WEEKLY"|"MONTHLY";weekday?:number|null|undefined;dayOfMonth?:number|null|undefined;audienceType:"ALL_ACTIVE_STUDENTS"|"SELECTED_STUDENTS";studentIds:string[]}){
  if(value.recurrence==="WEEKLY"&&(value.weekday===undefined||value.weekday===null))throw conflict("REPORT_WEEKDAY_REQUIRED","اختر يوم الأسبوع للتقرير الأسبوعي");
  if(value.recurrence==="MONTHLY"&&(value.dayOfMonth===undefined||value.dayOfMonth===null))throw conflict("REPORT_DAY_OF_MONTH_REQUIRED","اختر يوم الشهر للتقرير الشهري");
  if(value.audienceType==="SELECTED_STUDENTS"&&!value.studentIds.length)throw conflict("REPORT_AUDIENCE_REQUIRED","اختر طالبًا واحدًا على الأقل");
}
async function validateScheduleStudents(placeId:string,audienceType:"ALL_ACTIVE_STUDENTS"|"SELECTED_STUDENTS",studentIds:string[]){
  if(audienceType!=="SELECTED_STUDENTS")return;
  const prisma:any=getPrisma(),unique=[...new Set(studentIds)],count=await prisma.student.count({where:{id:{in:unique},placeId,status:"ACTIVE"}});
  if(count!==unique.length)throw conflict("REPORT_AUDIENCE_INVALID","بعض الطلاب خارج المكان الحالي أو غير نشطين");
}
function orderedSchedule(row:any){return {...row,channels:[...(row.channels??[])].sort((a:any,b:any)=>a.priority-b.priority),students:row.students??[]};}

reportRouter.get("/reports/schedules",async(req,res)=>{
  const auth=req.auth!,placeId=String(req.query.placeId??"").trim();
  if(!placeId)throw conflict("PLACE_REQUIRED","اختر المكان لعرض جدولة التقارير");
  assertPlaceView(auth,"REPORTS_VIEW",placeId);
  const prisma:any=getPrisma(),rows=await prisma.reportSchedule.findMany({where:{placeId},include:{channels:true,students:true},orderBy:{createdAt:"desc"}});
  res.json({data:rows.map(orderedSchedule)});
});

reportRouter.post("/reports/schedules",async(req,res)=>{
  const auth=req.auth!,body=z.object({
    placeId:z.string().uuid(),name:z.string().trim().min(2).max(120),enabled:z.boolean().default(true),recurrence:reportRecurrence,
    localTimeMinutes:z.number().int().min(0).max(1439),weekday:z.number().int().min(0).max(6).nullable().optional(),dayOfMonth:z.number().int().min(1).max(28).nullable().optional(),
    lookbackDays:z.number().int().min(1).max(365).default(7),recipientType:reportRecipient.default("GUARDIAN"),audienceType:reportAudience.default("ALL_ACTIVE_STUDENTS"),studentIds:reportStudentIds,channels:reportChannelRoutes
  }).parse(req.body);
  assertPermission(auth,"REPORTS_VIEW");assertPlaceMutation(auth,"COMMUNICATIONS_SEND",body.placeId);assertLicensedFeature("messaging");
  validateScheduleShape(body);await validateScheduleStudents(body.placeId,body.audienceType,body.studentIds);
  const prisma:any=getPrisma(),nextRunAt=computeReportScheduleNextRunAt(body,new Date()),ordered=[...body.channels].sort((a,b)=>a.priority-b.priority),uniqueStudents=[...new Set(body.studentIds)];
  const row=await prisma.$transaction(async(tx:any)=>{
    const schedule=await tx.reportSchedule.create({data:{id:randomUUID(),placeId:body.placeId,name:body.name,enabled:body.enabled,recurrence:body.recurrence,localTimeMinutes:body.localTimeMinutes,weekday:body.recurrence==="WEEKLY"?body.weekday??null:null,dayOfMonth:body.recurrence==="MONTHLY"?body.dayOfMonth??null:null,lookbackDays:body.lookbackDays,recipientType:body.recipientType,audienceType:body.audienceType,createdByUserId:auth.user.id,nextRunAt}});
    for(const route of ordered)await tx.reportScheduleChannel.create({data:{id:randomUUID(),scheduleId:schedule.id,channel:route.channel,priority:route.priority,enabled:route.enabled}});
    if(body.audienceType==="SELECTED_STUDENTS")for(const studentId of uniqueStudents)await tx.reportScheduleStudent.create({data:{id:randomUUID(),scheduleId:schedule.id,studentId}});
    return tx.reportSchedule.findUnique({where:{id:schedule.id},include:{channels:true,students:true}});
  });
  res.status(201).json({data:orderedSchedule(row)});
});

reportRouter.patch("/reports/schedules/:id",async(req,res)=>{
  const auth=req.auth!,body=z.object({
    expectedVersion:z.number().int().min(1),name:z.string().trim().min(2).max(120).optional(),enabled:z.boolean().optional(),recurrence:reportRecurrence.optional(),
    localTimeMinutes:z.number().int().min(0).max(1439).optional(),weekday:z.number().int().min(0).max(6).nullable().optional(),dayOfMonth:z.number().int().min(1).max(28).nullable().optional(),
    lookbackDays:z.number().int().min(1).max(365).optional(),recipientType:reportRecipient.optional(),audienceType:reportAudience.optional(),studentIds:reportStudentIds.optional(),channels:reportChannelRoutes.optional()
  }).parse(req.body),prisma:any=getPrisma();
  const existing=await prisma.reportSchedule.findUnique({where:{id:req.params.id},include:{channels:true,students:true}});
  if(!existing)throw notFound("REPORT_SCHEDULE_NOT_FOUND","جدولة التقرير غير موجودة");
  assertPermission(auth,"REPORTS_VIEW");assertPlaceMutation(auth,"COMMUNICATIONS_SEND",existing.placeId);assertLicensedFeature("messaging");
  const recurrence=body.recurrence??existing.recurrence,weekday=body.weekday!==undefined?body.weekday:existing.weekday,dayOfMonth=body.dayOfMonth!==undefined?body.dayOfMonth:existing.dayOfMonth,audienceType=body.audienceType??existing.audienceType,studentIds=body.studentIds??existing.students.map((row:any)=>row.studentId);
  validateScheduleShape({recurrence,weekday,dayOfMonth,audienceType,studentIds});await validateScheduleStudents(existing.placeId,audienceType,studentIds);
  const timingChanged=body.recurrence!==undefined||body.localTimeMinutes!==undefined||body.weekday!==undefined||body.dayOfMonth!==undefined||(body.enabled===true&&!existing.enabled);
  const data:any={version:{increment:1}};
  if(body.name!==undefined)data.name=body.name;if(body.enabled!==undefined)data.enabled=body.enabled;if(body.recurrence!==undefined)data.recurrence=body.recurrence;if(body.localTimeMinutes!==undefined)data.localTimeMinutes=body.localTimeMinutes;if(body.lookbackDays!==undefined)data.lookbackDays=body.lookbackDays;if(body.recipientType!==undefined)data.recipientType=body.recipientType;if(body.audienceType!==undefined)data.audienceType=body.audienceType;
  data.weekday=recurrence==="WEEKLY"?weekday??null:null;data.dayOfMonth=recurrence==="MONTHLY"?dayOfMonth??null:null;
  if(timingChanged)data.nextRunAt=computeReportScheduleNextRunAt({recurrence,localTimeMinutes:body.localTimeMinutes??existing.localTimeMinutes,weekday,dayOfMonth},new Date());
  const row=await prisma.$transaction(async(tx:any)=>{
    const changed=await tx.reportSchedule.updateMany({where:{id:existing.id,version:body.expectedVersion},data});if(changed.count!==1)throw conflict("VERSION_CONFLICT","تم تعديل جدولة التقرير بواسطة مستخدم آخر");
    if(body.channels){await tx.reportScheduleChannel.deleteMany({where:{scheduleId:existing.id}});for(const route of [...body.channels].sort((a,b)=>a.priority-b.priority))await tx.reportScheduleChannel.create({data:{id:randomUUID(),scheduleId:existing.id,channel:route.channel,priority:route.priority,enabled:route.enabled}});}
    if(body.studentIds!==undefined||body.audienceType!==undefined){await tx.reportScheduleStudent.deleteMany({where:{scheduleId:existing.id}});if(audienceType==="SELECTED_STUDENTS")for(const studentId of [...new Set(studentIds)])await tx.reportScheduleStudent.create({data:{id:randomUUID(),scheduleId:existing.id,studentId}});}
    return tx.reportSchedule.findUnique({where:{id:existing.id},include:{channels:true,students:true}});
  });
  res.json({data:orderedSchedule(row)});
});

reportRouter.post("/reports/schedules/:id/run-now",async(req,res)=>{
  const auth=req.auth!,body=z.object({requestId:z.string().trim().min(8).max(120),background:z.boolean().default(false)}).parse(req.body),prisma:any=getPrisma(),schedule=await prisma.reportSchedule.findUnique({where:{id:req.params.id}});
  if(!schedule)throw notFound("REPORT_SCHEDULE_NOT_FOUND","جدولة التقرير غير موجودة");
  assertPermission(auth,"REPORTS_VIEW");assertPlaceMutation(auth,"COMMUNICATIONS_SEND",schedule.placeId);assertLicensedFeature("messaging");
  const result=await runReportScheduleNow(schedule.id,body.requestId,auth.user.id,new Date(),{background:body.background});
  res.status(result.replayed?200:201).json({data:result});
});

reportRouter.get("/reports/schedule-runs",async(req,res)=>{
  const auth=req.auth!,placeId=String(req.query.placeId??"").trim();
  if(!placeId)throw conflict("PLACE_REQUIRED","اختر المكان لعرض سجل التقارير المجدولة");
  assertPlaceView(auth,"REPORTS_VIEW",placeId);
  const summary=String(req.query.summary??"")==="1",rawLimit=Number(req.query.limit??(summary?50:200)),limit=Number.isFinite(rawLimit)?Math.min(200,Math.max(1,Math.trunc(rawLimit))):(summary?50:200),prisma:any=getPrisma();
  if(summary){const rows=await prisma.reportScheduleRun.findMany({where:{placeId},select:{id:true,scheduleId:true,runType:true,status:true,createdAt:true},orderBy:{createdAt:"desc"},take:limit});return res.json({data:rows});}
  const rows=await prisma.reportScheduleRun.findMany({where:{placeId},include:{schedule:true,deliveries:{include:{attempts:true}}},orderBy:{createdAt:"desc"},take:limit});
  res.json({data:rows.map((row:any)=>({...row,deliveries:row.deliveries.map((delivery:any)=>({...delivery,attempts:[...delivery.attempts].sort((a:any,b:any)=>a.priority-b.priority)}))}))});
});
