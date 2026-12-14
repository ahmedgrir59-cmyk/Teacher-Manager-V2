import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { addDateDays, dateOnlyWeekday, localDateTimeToUtc, localInfo } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPlaceMutation, assertPlaceView, assertPermission, requireAuth } from "../auth/context.js";
import { conflict, notFound } from "../http-error.js";
import { assertTeacherSessionWindowAvailable, withTeacherScheduleLocks } from "../scheduling-conflicts.js";
import { closeOpenAttendanceSession } from "../attendance-session-service.js";

export const schedulingRouter = Router();
schedulingRouter.use(requireAuth);
const isoDate = z.string().datetime();
const dbDateKey = (date: Date) => date.toISOString().slice(0, 10);
async function loadGroup(id: string) {
  const g = await getPrisma().studyGroup.findUnique({ where: { id }, include: { place: true } });
  if (!g) throw notFound("GROUP_NOT_FOUND", "المجموعة غير موجودة");
  return g;
}
function saturdayOfDateKey(dateKey: string) {
  const weekday = dateOnlyWeekday(dateKey);
  return addDateDays(dateKey, -((weekday + 1) % 7));
}

schedulingRouter.get("/scheduling/timetable", async (req, res) => {
  const auth = req.auth!;
  assertPermission(auth, "SCHEDULING_VIEW");
  const weekRaw = String(req.query.weekStart ?? "");
  const placeId = String(req.query.placeId ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekRaw) || Number.isNaN(Date.parse(`${weekRaw}T00:00:00.000Z`))) throw new Error("TIMETABLE_WEEK_INVALID");
  if (placeId) assertPlaceView(auth, "SCHEDULING_VIEW", placeId);
  const saturdayKey = saturdayOfDateKey(weekRaw), days = Array.from({ length: 7 }, (_, i) => addDateDays(saturdayKey, i));
  const rangeStart = localDateTimeToUtc(saturdayKey, 0), rangeEnd = localDateTimeToUtc(addDateDays(saturdayKey, 7), 0);
  const prisma = getPrisma(), allowed = auth.user.role === "OWNER" ? undefined : auth.accessiblePlaceIds;
  const groupWhere: any = { status: { not: "ARCHIVED" } }; if (placeId) groupWhere.placeId = placeId; else if (allowed) groupWhere.placeId = { in: allowed };
  const sessionWhere: any = { scheduledStart: { gte: rangeStart, lt: rangeEnd } }; if (placeId) sessionWhere.placeId = placeId; else if (allowed) sessionWhere.placeId = { in: allowed };
  const [groups, materialized] = await Promise.all([
    prisma.studyGroup.findMany({ where: groupWhere, include: { place: true, scheduleRules: { where: { status: "ACTIVE" } } } }),
    prisma.scheduledSession.findMany({ where: sessionWhere, include: { group: true, place: true } }),
  ]);
  const materializedOccurrences = new Set(materialized.filter(s=>s.sourceRuleId).map(s=>`${s.sourceRuleId}:${localInfo(s.scheduledStart).dateKey}`));
  const cards:any[]=[],weekEndKey=days[6]!;
  for (const group of groups) for (const rule of group.scheduleRules) {
    if (dbDateKey(rule.endsOn) < saturdayKey || dbDateKey(rule.startsOn) > weekEndKey) continue;
    for (const dayKey of days) {
      if (dateOnlyWeekday(dayKey) !== rule.weekday) continue;
      if (materializedOccurrences.has(`${rule.id}:${dayKey}`)) continue;
      cards.push({id:`rule:${rule.id}:${dayKey}`,kind:"RECURRING",date:dayKey,weekday:rule.weekday,startMinutes:rule.localStartMinutes,durationMinutes:rule.durationMinutes,title:rule.title??group.name,group:{id:group.id,name:group.name},place:{id:group.place.id,name:group.place.name}});
    }
  }
  for (const session of materialized) {
    if(session.status==="CANCELLED"||session.group.status==="ARCHIVED") continue;
    const info=localInfo(session.scheduledStart);
    cards.push({id:session.id,kind:session.sessionType,date:info.dateKey,startMinutes:info.minutes,durationMinutes:Math.round((session.scheduledEnd.getTime()-session.scheduledStart.getTime())/60_000),title:session.title??session.group.name,status:session.status,group:{id:session.group.id,name:session.group.name},place:{id:session.place.id,name:session.place.name},version:session.version});
  }
  cards.sort((a,b)=>a.date.localeCompare(b.date)||a.startMinutes-b.startMinutes);
  res.json({data:{weekStart:saturdayKey,days,cards}});
});


schedulingRouter.post("/scheduling/occurrences/open",async(req,res)=>{
  const auth=req.auth!,body=z.object({sourceRuleId:z.string().uuid(),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).parse(req.body),prisma=getPrisma();
  assertLicensedFeature("attendance");
  const rule=await prisma.groupScheduleRule.findUnique({where:{id:body.sourceRuleId},include:{group:{include:{place:true}}}});
  if(!rule||rule.status!=="ACTIVE"||rule.group.status==="ARCHIVED")throw notFound("SCHEDULE_RULE_NOT_FOUND","الموعد المتكرر غير موجود أو غير نشط");
  assertPlaceMutation(auth,"ATTENDANCE_RECORD",rule.group.placeId);
  if(body.date<dbDateKey(rule.startsOn)||body.date>dbDateKey(rule.endsOn)||dateOnlyWeekday(body.date)!==rule.weekday)throw conflict("OCCURRENCE_OUTSIDE_RULE","التاريخ لا يطابق قاعدة الموعد");
  const start=localDateTimeToUtc(body.date,rule.localStartMinutes),end=new Date(start.getTime()+rule.durationMinutes*60_000),teacherId=rule.group.teacherUserId??auth.user.id;
  await withTeacherScheduleLocks([teacherId],async()=>{
    const existing=await prisma.scheduledSession.findFirst({where:{sourceRuleId:rule.id,scheduledStart:start}});
    if(existing){if(existing.status==="CANCELLED")throw conflict("OCCURRENCE_CANCELLED","تم إلغاء هذه الحصة ولا يمكن فتحها مرة أخرى بصمت");res.json({data:{...existing,idempotentReplay:true}});return;}
    await assertTeacherSessionWindowAvailable(teacherId,start,end,{excludeRuleId:rule.id});
    const created=await prisma.scheduledSession.create({data:{id:randomUUID(),groupId:rule.groupId,placeId:rule.group.placeId,sourceRuleId:rule.id,title:rule.title,scheduledStart:start,scheduledEnd:end,sessionType:"REGULAR",status:"OPEN",updatedAt:new Date()}});
    await audit(auth.user.id,"RECURRING_SESSION_OPENED","GROUP",rule.groupId,rule.group.placeId,{sessionId:created.id,sourceRuleId:rule.id,date:body.date});
    res.status(201).json({data:{...created,idempotentReplay:false}});
  });
});

schedulingRouter.post("/scheduling/groups/:groupId/start-attendance",async(req,res)=>{
  const auth=req.auth!,prisma=getPrisma(),now=new Date(),today=localInfo(now).dateKey;
  assertLicensedFeature("attendance");
  const group=await prisma.studyGroup.findUnique({
    where:{id:req.params.groupId},
    include:{place:true,scheduleRules:{where:{status:"ACTIVE"},orderBy:[{weekday:"asc"},{localStartMinutes:"asc"}]}}
  });
  if(!group||group.status==="ARCHIVED")throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة أو مؤرشفة");
  assertPlaceMutation(auth,"ATTENDANCE_RECORD",group.placeId);
  const teacherId=group.teacherUserId??auth.user.id;
  return withTeacherScheduleLocks([teacherId],async()=>{
    const open=await prisma.scheduledSession.findFirst({where:{groupId:group.id,status:"OPEN"},orderBy:{scheduledStart:"desc"}});
    if(open){res.json({data:{session:open,startMode:"EXISTING_OPEN",idempotentReplay:true}});return;}

    const otherOpen=await prisma.scheduledSession.findMany({where:{placeId:group.placeId,status:"OPEN",groupId:{not:group.id},group:{OR:[{teacherUserId:teacherId},{teacherUserId:null}]}},orderBy:{scheduledStart:"asc"}});
    for(const previous of otherOpen)await closeOpenAttendanceSession({sessionId:previous.id,actorId:auth.user.id,reason:"SWITCH_GROUP"});

    const weekday=dateOnlyWeekday(today);
    const rule=group.scheduleRules.find(r=>r.weekday===weekday&&today>=dbDateKey(r.startsOn)&&today<=dbDateKey(r.endsOn));
    if(rule){
      const start=localDateTimeToUtc(today,rule.localStartMinutes),end=new Date(start.getTime()+rule.durationMinutes*60_000);
      const existing=await prisma.scheduledSession.findFirst({where:{sourceRuleId:rule.id,scheduledStart:start}});
      if(existing?.status==="CANCELLED")throw conflict("OCCURRENCE_CANCELLED","تم إلغاء حصة اليوم ولا يمكن فتحها مرة أخرى تلقائيًا");
      if(existing?.status==="OPEN"){res.json({data:{session:existing,startMode:"EXISTING_OPEN",idempotentReplay:true}});return;}
      if(!existing){
        await assertTeacherSessionWindowAvailable(teacherId,start,end,{excludeRuleId:rule.id});
        const created=await prisma.scheduledSession.create({data:{id:randomUUID(),groupId:group.id,placeId:group.placeId,sourceRuleId:rule.id,title:rule.title,scheduledStart:start,scheduledEnd:end,sessionType:"REGULAR",status:"OPEN",updatedAt:new Date()}});
        await audit(auth.user.id,"ATTENDANCE_SESSION_AUTO_STARTED","GROUP",group.id,group.placeId,{sessionId:created.id,startMode:"RECURRING",sourceRuleId:rule.id,date:today});
        res.status(201).json({data:{session:created,startMode:"RECURRING",idempotentReplay:false}});return;
      }
    }

    const durationMinutes=Number(rule?.durationMinutes??group.scheduleRules[0]?.durationMinutes??90),start=new Date(),end=new Date(start.getTime()+durationMinutes*60_000);
    await assertTeacherSessionWindowAvailable(teacherId,start,end);
    const created=await prisma.scheduledSession.create({data:{id:randomUUID(),groupId:group.id,placeId:group.placeId,title:"حصة استثنائية",scheduledStart:start,scheduledEnd:end,sessionType:"ONE_OFF",status:"OPEN",updatedAt:new Date()}});
    await audit(auth.user.id,"ATTENDANCE_SESSION_AUTO_STARTED","GROUP",group.id,group.placeId,{sessionId:created.id,startMode:"ONE_OFF",date:today});
    res.status(201).json({data:{session:created,startMode:"ONE_OFF",idempotentReplay:false}});
  });
});

schedulingRouter.post("/scheduling/one-off", async (req, res) => {
  const auth = req.auth!;
  const body = z.object({ groupId: z.string().uuid(), scheduledStart: isoDate, scheduledEnd: isoDate, title: z.string().trim().max(160).optional() }).parse(req.body);
  const g = await loadGroup(body.groupId);
  assertPlaceMutation(auth, "SCHEDULING_MANAGE", g.placeId);
  const start = new Date(body.scheduledStart);
  const end = new Date(body.scheduledEnd);
  if (end <= start) throw conflict("TIME_RANGE_INVALID", "نهاية الحصة يجب أن تكون بعد البداية");
  const teacherId = g.teacherUserId ?? auth.user.id;
  await withTeacherScheduleLocks([teacherId], async () => {
    await assertTeacherSessionWindowAvailable(teacherId, start, end);
    const s = await getPrisma().scheduledSession.create({
      data: { id: randomUUID(), groupId: g.id, placeId: g.placeId, title: body.title ?? null, scheduledStart: start, scheduledEnd: end, sessionType: "ONE_OFF", updatedAt: new Date() },
    });
    await audit(auth.user.id, "ONE_OFF_SESSION_CREATED", "GROUP", g.id, g.placeId, { sessionId: s.id });
    res.status(201).json({ data: s });
  });
});

schedulingRouter.patch("/scheduling/sessions/:id/reschedule", async (req, res) => {
  const auth = req.auth!;
  const body = z.object({ scheduledStart: isoDate, scheduledEnd: isoDate, reason: z.string().trim().min(3).max(500), expectedVersion: z.number().int().min(1) }).parse(req.body);
  const prisma = getPrisma();
  const s = await prisma.scheduledSession.findUnique({ where: { id: req.params.id }, include: { group: true } });
  if (!s) throw notFound("SESSION_NOT_FOUND", "الحصة غير موجودة");
  assertPlaceMutation(auth, "SCHEDULING_MANAGE", s.placeId);
  if (s.version !== body.expectedVersion) throw conflict("VERSION_CONFLICT", "تم تعديل الحصة بواسطة مستخدم آخر");
  const start = new Date(body.scheduledStart);
  const end = new Date(body.scheduledEnd);
  if (end <= start) throw conflict("TIME_RANGE_INVALID", "نهاية الحصة يجب أن تكون بعد البداية");
  const teacherId = s.group.teacherUserId ?? auth.user.id;
  await withTeacherScheduleLocks([teacherId], async () => {
    const fresh = await prisma.scheduledSession.findUnique({ where: { id: s.id }, include: { group: true } });
    if (!fresh) throw notFound("SESSION_NOT_FOUND", "الحصة غير موجودة");
    if (fresh.version !== body.expectedVersion) throw conflict("VERSION_CONFLICT", "تم تعديل الحصة بواسطة مستخدم آخر");
    await assertTeacherSessionWindowAvailable(teacherId, start, end, { excludeSessionId: s.id, ...(s.sourceRuleId!==null?{excludeRuleId:s.sourceRuleId}:{}) });
    const updated = await prisma.scheduledSession.update({ where: { id: s.id }, data: { scheduledStart: start, scheduledEnd: end, version: { increment: 1 } } });
    await audit(auth.user.id, "SESSION_RESCHEDULED", "GROUP", s.groupId, s.placeId, { sessionId: s.id, reason: body.reason });
    res.json({ data: updated });
  });
});

schedulingRouter.post("/scheduling/sessions/:id/cancel", async (req, res) => {
  const auth = req.auth!;
  const body = z.object({ reason: z.string().trim().min(3).max(500), expectedVersion: z.number().int().min(1) }).parse(req.body);
  const prisma = getPrisma();
  const s = await prisma.scheduledSession.findUnique({ where: { id: req.params.id } });
  if (!s) throw notFound("SESSION_NOT_FOUND", "الحصة غير موجودة");
  assertPlaceMutation(auth, "SCHEDULING_MANAGE", s.placeId);
  if (s.version !== body.expectedVersion) throw conflict("VERSION_CONFLICT", "تم تعديل الحصة بواسطة مستخدم آخر");
  const updated = await prisma.scheduledSession.update({ where: { id: s.id }, data: { status: "CANCELLED", cancelReason: body.reason, version: { increment: 1 } } });
  await audit(auth.user.id, "SESSION_CANCELLED", "GROUP", s.groupId, s.placeId, { sessionId: s.id, reason: body.reason });
  res.json({ data: updated });
});
