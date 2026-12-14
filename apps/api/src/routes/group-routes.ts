import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { KeyedSerialExecutor, educationStageForGradeLevel, educationStages, groupScheduleModes, isGradeLevelForEducationStage, localDayBoundsUtc, localInfo, minutesOverlap, normalizeGroupName, type EducationStage } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { badRequest, conflict, notFound } from "../http-error.js";
import { assertTeacherRuleWindowAvailable, withTeacherScheduleLocks } from "../scheduling-conflicts.js";

export const groupRouter=Router(); groupRouter.use(requireAuth);
const membershipSerial=new KeyedSerialExecutor();
const scheduleSchema=z.object({title:z.string().trim().max(160).optional(),weekday:z.number().int().min(0).max(6),localStartMinutes:z.number().int().min(0).max(1439),durationMinutes:z.number().int().min(15).max(720),startsOn:z.string().date(),endsOn:z.string().date()});
const editableScheduleSchema=scheduleSchema.extend({id:z.string().uuid().optional(),expectedVersion:z.number().int().min(1).optional(),active:z.boolean().optional()});
const createSchema=z.object({placeId:z.string().uuid(),name:z.string().trim().min(2).max(120),subject:z.string().trim().max(120).optional(),educationStage:z.enum(educationStages).optional(),gradeLevel:z.string().trim().max(120).optional(),academicYear:z.string().trim().max(40).optional(),scheduleMode:z.enum(groupScheduleModes).optional(),capacity:z.number().int().min(1).max(500).default(40),teacherUserId:z.string().uuid().optional(),schedules:z.array(scheduleSchema).max(12).default([])});
const dateOnly=(s:string)=>new Date(`${s}T00:00:00.000Z`);
const assertCanonicalGroupAcademic=(educationStage:EducationStage|null|undefined,gradeLevel:string|null|undefined)=>{if(educationStage&&(!gradeLevel||!isGradeLevelForEducationStage(educationStage,gradeLevel)))throw badRequest("GROUP_STAGE_GRADE_MISMATCH","المرحلة التعليمية والصف الدراسي غير متوافقين");};
const assertStudentMatchesGroup=(student:{gradeLevel:string|null},group:{educationStage:string|null;gradeLevel:string|null})=>{const studentStage=educationStageForGradeLevel(student.gradeLevel);if(studentStage&&group.educationStage&&studentStage!==group.educationStage)throw conflict("STUDENT_GROUP_ACADEMIC_MISMATCH","المرحلة التعليمية للطالب لا تطابق المجموعة");if(studentStage&&student.gradeLevel&&group.gradeLevel&&student.gradeLevel!==group.gradeLevel)throw conflict("STUDENT_GROUP_ACADEMIC_MISMATCH","الصف الدراسي للطالب لا يطابق المجموعة");};

async function loadGroup(id:string){ const g=await getPrisma().studyGroup.findUnique({where:{id},include:{place:true,teacher:true,scheduleRules:{where:{status:"ACTIVE"},orderBy:[{weekday:"asc"},{localStartMinutes:"asc"}]}}}); if(!g) throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة"); return g; }

const groupDeletionSafety=async(db:any,groupId:string)=>{
  const [memberships,membershipPeriods,scheduleRules,sessions,assessments,billingPolicies,feeOverrides]=await Promise.all([
    db.groupMembership.count({where:{groupId}}),
    db.groupMembershipPeriod.count({where:{groupId}}),
    db.groupScheduleRule.count({where:{groupId}}),
    db.scheduledSession.count({where:{groupId}}),
    db.assessment.count({where:{groupId}}),
    db.groupBillingPolicy.count({where:{groupId}}),
    db.groupStudentFeeOverride.count({where:{groupId}})
  ]);
  const counts={memberships,membershipPeriods,scheduleRules,sessions,assessments,billingPolicies,feeOverrides};
  const blockers=Object.entries(counts).filter(([,count])=>Number(count)>0).map(([code,count])=>({code,count:Number(count)}));
  return {canDelete:blockers.length===0,blockers,counts};
};

groupRouter.post("/groups",async(req,res)=>{
 const auth=req.auth!,body=createSchema.parse(req.body); assertPlaceMutation(auth,"GROUPS_CREATE",body.placeId); assertCanonicalGroupAcademic(body.educationStage,body.gradeLevel); const prisma=getPrisma(); const place=await prisma.place.findFirst({where:{id:body.placeId,status:"ACTIVE"}}); if(!place) throw notFound("PLACE_NOT_FOUND","المكان غير موجود أو غير نشط"); const teacherUserId=body.teacherUserId??auth.user.id, scheduleMode=body.scheduleMode??(body.schedules.length?"FIXED":"FLEXIBLE"); if(scheduleMode==="FLEXIBLE"&&body.schedules.length)throw badRequest("FLEXIBLE_GROUP_RECURRING_SCHEDULE","المجموعة المرنة لا تقبل مواعيد أسبوعية متكررة؛ غيّر نظام المواعيد إلى ثابت أولًا");
 const teacher=await prisma.user.findFirst({where:{id:teacherUserId,status:"ACTIVE"}}); if(!teacher) throw notFound("TEACHER_NOT_FOUND","المدرس غير موجود");
 await withTeacherScheduleLocks([teacherUserId],async()=>{
  for(let i=0;i<body.schedules.length;i++){ const rule=body.schedules[i]!; await assertTeacherRuleWindowAvailable(teacherUserId,rule); for(let j=0;j<i;j++){const previous=body.schedules[j]!; if(previous.weekday===rule.weekday && dateOnly(previous.startsOn)<=dateOnly(rule.endsOn)&&dateOnly(previous.endsOn)>=dateOnly(rule.startsOn)&&minutesOverlap(previous.localStartMinutes,previous.durationMinutes,rule.localStartMinutes,rule.durationMinutes)) throw conflict("GROUP_SCHEDULE_SELF_CONFLICT","يوجد تعارض بين مواعيد المجموعة نفسها");}}
  try { const g=await prisma.studyGroup.create({data:{id:randomUUID(),name:body.name,normalizedName:normalizeGroupName(body.name),subject:body.subject??null,educationStage:body.educationStage??null,gradeLevel:body.gradeLevel??null,academicYear:body.academicYear??null,scheduleMode,capacity:body.capacity,placeId:body.placeId,teacherUserId,updatedAt:new Date(),scheduleRules:{create:body.schedules.map(rule=>({id:randomUUID(),title:rule.title??null,weekday:rule.weekday,localStartMinutes:rule.localStartMinutes,durationMinutes:rule.durationMinutes,startsOn:dateOnly(rule.startsOn),endsOn:dateOnly(rule.endsOn),updatedAt:new Date()}))}}}); await audit(auth.user.id,"GROUP_CREATED","GROUP",g.id,g.placeId,{name:g.name,scheduleCount:body.schedules.length}); res.status(201).json({data:await loadGroup(g.id)}); } catch(e:any){ if(String(e?.message).toLowerCase().includes("unique")) throw conflict("GROUP_NAME_EXISTS","يوجد مجموعة بنفس الاسم في المكان"); throw e; }
 });
});

groupRouter.get("/groups",async(req,res)=>{
  const auth=req.auth!,prisma=getPrisma();
  const placeId=String(req.query.placeId??""), status=String(req.query.status??""), name=String(req.query.name??""), educationStage=String(req.query.educationStage??""), gradeLevel=String(req.query.gradeLevel??"");
  if(placeId) assertPlaceView(auth,"GROUPS_VIEW",placeId);
  if(educationStage&&!(educationStages as readonly string[]).includes(educationStage))throw badRequest("GROUP_STAGE_INVALID","المرحلة التعليمية غير صالحة");
  if(educationStage&&gradeLevel)assertCanonicalGroupAcademic(educationStage as EducationStage,gradeLevel);
  const where:any={}; if(placeId)where.placeId=placeId; else if(auth.user.role!=="OWNER")where.placeId={in:auth.accessiblePlaceIds}; if(status)where.status=status; if(name)where.normalizedName={contains:normalizeGroupName(name)}; if(educationStage)where.educationStage=educationStage; if(gradeLevel)where.gradeLevel=gradeLevel;
  const rows=await prisma.studyGroup.findMany({where,include:{place:true,scheduleRules:{where:{status:"ACTIVE"},orderBy:[{weekday:"asc"},{localStartMinutes:"asc"}]},_count:{select:{memberships:{where:{leftAt:null}}}}},orderBy:{name:"asc"}});
  res.json({data:rows});
});

groupRouter.get("/groups/:id/workspace",async(req,res)=>{
  const auth=req.auth!,g=await loadGroup(req.params.id);
  assertPlaceView(auth,"GROUPS_VIEW",g.placeId);
  const prisma=getPrisma();
  const [members,activity,deletionSafety]=await Promise.all([
    prisma.groupMembership.findMany({where:{groupId:g.id,leftAt:null},include:{student:true},orderBy:{student:{fullName:"asc"}}}),
    prisma.auditLog.findMany({where:{entityType:"GROUP",entityId:g.id},orderBy:{createdAt:"desc"},take:100}),
    groupDeletionSafety(prisma,g.id)
  ]);
  const canSeeGrades=auth.user.role==="OWNER"||auth.permissions.includes("GRADES_VIEW" as any);
  const assessments=canSeeGrades?await prisma.assessment.findMany({where:{groupId:g.id,status:"ACTIVE"},orderBy:{assessmentDate:"desc"},take:30}):[];
  const recentSessions=await prisma.scheduledSession.findMany({where:{groupId:g.id,status:{not:"CANCELLED"}},orderBy:{scheduledStart:"desc"},take:20});
  res.json({data:{group:g,students:members.map(x=>x.student),assessments,recentSessions,activity,deletionSafety}});
});

groupRouter.get("/groups/:id/attendance-snapshot",async(req,res)=>{
 const a=req.auth!,g=await loadGroup(req.params.id);assertLicensedFeature("attendance");assertPlaceView(a,"ATTENDANCE_VIEW",g.placeId);const p=getPrisma(),d=localInfo(new Date()).dateKey,{start,end}=localDayBoundsUtc(d);
 const [m,s]=await Promise.all([p.groupMembership.findMany({where:{groupId:g.id,leftAt:null},select:{studentId:true,student:{select:{attendanceRecords:{where:{voidedAt:null,session:{is:{groupId:g.id}}},orderBy:{occurredAt:"desc"},take:1,select:{status:true,occurredAt:true,session:{select:{scheduledStart:true}}}}}}}}),p.scheduledSession.findMany({where:{groupId:g.id,status:{not:"CANCELLED"},scheduledStart:{gte:start,lt:end}},select:{id:true}})]),ids=s.map(x=>x.id),rows=ids.length?await p.attendanceRecord.findMany({where:{sessionId:{in:ids},voidedAt:null},select:{studentId:true,status:true,occurredAt:true,session:{select:{scheduledStart:true}}},orderBy:{occurredAt:"desc"}}):[],today:Record<string,unknown>={},last:Record<string,unknown>={};
 for(const x of rows)if(!today[x.studentId])today[x.studentId]={status:x.status,occurredAt:x.occurredAt,sessionScheduledStart:x.session.scheduledStart};for(const x of m){const y=x.student.attendanceRecords[0];if(y)last[x.studentId]={status:y.status,occurredAt:y.occurredAt,sessionScheduledStart:y.session.scheduledStart};}res.json({data:{date:d,hasTodaySession:ids.length>0,todayAttendanceByStudent:today,lastAttendanceByStudent:last}});
});
groupRouter.get("/groups/:id/grade-snapshot",async(req,res)=>{
 const a=req.auth!,g=await loadGroup(req.params.id);assertLicensedFeature("grades");assertPlaceView(a,"GRADES_VIEW",g.placeId);const m=await getPrisma().groupMembership.findMany({where:{groupId:g.id,leftAt:null},select:{studentId:true,student:{select:{gradeRecords:{where:{assessment:{is:{groupId:g.id,status:"ACTIVE"}}},orderBy:[{assessment:{assessmentDate:"desc"}},{updatedAt:"desc"}],take:1,select:{score:true,assessment:{select:{id:true,title:true,maxScore:true,assessmentDate:true}}}}}}}}),out:Record<string,unknown>={};for(const x of m){const y=x.student.gradeRecords[0];if(y)out[x.studentId]={score:y.score,assessmentId:y.assessment.id,title:y.assessment.title,maxScore:y.assessment.maxScore,assessmentDate:y.assessment.assessmentDate};}res.json({data:{latestGradeByStudent:out}});
});

groupRouter.patch("/groups/:id",async(req,res)=>{
  const auth=req.auth!;
  const body=z.object({
    placeId:z.string().uuid().optional(),name:z.string().trim().min(2).max(120).optional(),subject:z.string().trim().max(120).nullable().optional(),educationStage:z.enum(educationStages).nullable().optional(),gradeLevel:z.string().trim().max(120).nullable().optional(),academicYear:z.string().trim().max(40).nullable().optional(),scheduleMode:z.enum(groupScheduleModes).optional(),capacity:z.number().int().min(1).max(500).optional(),teacherUserId:z.string().uuid().optional(),status:z.enum(["ACTIVE","INACTIVE"]).optional(),schedules:z.array(editableScheduleSchema).max(12).optional(),expectedVersion:z.number().int().min(1)
  }).parse(req.body);
  const prisma=getPrisma(),g=await loadGroup(req.params.id);
  assertPlaceMutation(auth,"GROUPS_UPDATE",g.placeId);
  if(body.schedules!==undefined)assertPlaceMutation(auth,"SCHEDULING_MANAGE",g.placeId);
  if(g.status==="ARCHIVED") throw conflict("GROUP_ARCHIVED","لا يمكن تعديل مجموعة مؤرشفة");
  if(g.version!==body.expectedVersion) throw conflict("VERSION_CONFLICT","تم تعديل المجموعة بواسطة مستخدم آخر");
  const mergedStage=body.educationStage===undefined?(g.educationStage as EducationStage|null):body.educationStage, mergedGrade=body.gradeLevel===undefined?g.gradeLevel:body.gradeLevel;
  assertCanonicalGroupAcademic(mergedStage,mergedGrade);
  const targetScheduleMode=body.scheduleMode??g.scheduleMode;
  if(targetScheduleMode==="FLEXIBLE"&&body.schedules?.some(rule=>rule.active!==false))throw conflict("GROUP_SCHEDULE_MODE_CONFLICT","المجموعة المرنة لا تقبل مواعيد أسبوعية متكررة");
  if(body.scheduleMode==="FLEXIBLE"&&body.schedules===undefined&&g.scheduleRules.length)throw conflict("GROUP_SCHEDULE_MODE_CONFLICT","أوقف المواعيد الأسبوعية المتكررة أولًا قبل تحويل المجموعة إلى نظام مرن");
  const targetPlaceId=body.placeId??g.placeId, targetTeacherId=body.teacherUserId??g.teacherUserId??auth.user.id;
  if(targetPlaceId!==g.placeId){assertPlaceView(auth,"GROUPS_UPDATE",targetPlaceId);const target=await prisma.place.findFirst({where:{id:targetPlaceId,status:"ACTIVE"}});if(!target)throw notFound("PLACE_NOT_FOUND","المكان المستهدف غير موجود أو غير نشط");}
  if(body.capacity!==undefined){const count=await prisma.groupMembership.count({where:{groupId:g.id,leftAt:null}});if(body.capacity<count)throw conflict("GROUP_CAPACITY_TOO_SMALL","السعة الجديدة أقل من عدد الطلاب الحالي");}
  const branchChanged=targetPlaceId!==g.placeId;
  const members=branchChanged?await prisma.groupMembership.findMany({where:{groupId:g.id,leftAt:null},include:{student:{include:{memberships:{where:{leftAt:null,groupId:{not:g.id}},include:{group:{select:{id:true,name:true,placeId:true}}}}}}}}):[];
  for(const membership of members){const incompatible=membership.student.memberships.find(m=>m.group.placeId!==targetPlaceId);if(incompatible)throw conflict("GROUP_MOVE_STUDENT_CONFLICT",`لا يمكن نقل المكان لأن الطالب ${membership.student.fullName} مرتبط بالمجموعة ${incompatible.group.name} في مكان آخر`);}
  const syncRequested=body.schedules!==undefined,submittedSchedules=body.schedules??[],activeSchedules=submittedSchedules.filter(rule=>rule.active!==false),existingById=new Map(g.scheduleRules.map(rule=>[rule.id,rule]));
  if(syncRequested){
    const submittedIds=submittedSchedules.filter(rule=>rule.id).map(rule=>rule.id!);
    if(new Set(submittedIds).size!==submittedIds.length)throw badRequest("GROUP_SCHEDULE_DUPLICATE_ID","يوجد موعد مكرر في طلب التعديل");
    if(submittedIds.length!==g.scheduleRules.length||g.scheduleRules.some(rule=>!submittedIds.includes(rule.id)))throw conflict("GROUP_SCHEDULE_SET_STALE","تم تعديل مواعيد المجموعة بواسطة مستخدم آخر؛ أعد فتح المجموعة وحاول مرة أخرى");
    for(const rule of submittedSchedules){
      if(!rule.id)continue;
      const current=existingById.get(rule.id);if(!current)throw conflict("GROUP_SCHEDULE_SET_STALE","تم تعديل مواعيد المجموعة بواسطة مستخدم آخر؛ أعد فتح المجموعة وحاول مرة أخرى");
      if(rule.expectedVersion===undefined)throw badRequest("GROUP_SCHEDULE_VERSION_REQUIRED","تعذر التحقق من نسخة الموعد");
      if(current.version!==rule.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل أحد مواعيد المجموعة بواسطة مستخدم آخر");
    }
    for(let i=0;i<activeSchedules.length;i++){const rule=activeSchedules[i]!;for(let j=0;j<i;j++){const previous=activeSchedules[j]!;if(previous.weekday===rule.weekday&&dateOnly(previous.startsOn)<=dateOnly(rule.endsOn)&&dateOnly(previous.endsOn)>=dateOnly(rule.startsOn)&&minutesOverlap(previous.localStartMinutes,previous.durationMinutes,rule.localStartMinutes,rule.durationMinutes))throw conflict("GROUP_SCHEDULE_SELF_CONFLICT","يوجد تعارض بين مواعيد المجموعة نفسها");}}
  }
  try{
    const lockIds=[g.teacherUserId??auth.user.id,targetTeacherId];
    const result=await withTeacherScheduleLocks(lockIds,async()=>{
      if(targetTeacherId!==g.teacherUserId){const teacher=await prisma.user.findFirst({where:{id:targetTeacherId,status:"ACTIVE"}});if(!teacher)throw notFound("TEACHER_NOT_FOUND","المدرس غير موجود أو غير نشط");}
      const schedulesForConflict=syncRequested?activeSchedules:g.scheduleRules.map(rule=>({weekday:rule.weekday,localStartMinutes:rule.localStartMinutes,durationMinutes:rule.durationMinutes,startsOn:rule.startsOn.toISOString().slice(0,10),endsOn:rule.endsOn.toISOString().slice(0,10)}));
      if(syncRequested||targetTeacherId!==g.teacherUserId)for(const rule of schedulesForConflict)await assertTeacherRuleWindowAvailable(targetTeacherId,{weekday:rule.weekday,localStartMinutes:rule.localStartMinutes,durationMinutes:rule.durationMinutes,startsOn:rule.startsOn,endsOn:rule.endsOn},{excludeGroupId:g.id});
      return prisma.$transaction(async tx=>{
        if(branchChanged&&members.length){await tx.student.updateMany({where:{id:{in:members.map(m=>m.studentId)}},data:{placeId:targetPlaceId,version:{increment:1}}});}
        if(branchChanged){await tx.scheduledSession.updateMany({where:{groupId:g.id,status:{not:"CANCELLED"},scheduledStart:{gte:new Date()}},data:{placeId:targetPlaceId,version:{increment:1}}});}
        let added=0,updatedSchedules=0,archived=0;
        if(syncRequested){
          for(const rule of submittedSchedules){
            if(rule.id){
              const current=existingById.get(rule.id)!;
              if(rule.active===false){await tx.groupScheduleRule.update({where:{id:current.id},data:{status:"ARCHIVED",version:{increment:1}}});archived++;continue;}
              const title=rule.title===undefined?current.title:rule.title??null;
              const changed=title!==current.title||rule.weekday!==current.weekday||rule.localStartMinutes!==current.localStartMinutes||rule.durationMinutes!==current.durationMinutes||rule.startsOn!==current.startsOn.toISOString().slice(0,10)||rule.endsOn!==current.endsOn.toISOString().slice(0,10);
              if(changed){await tx.groupScheduleRule.update({where:{id:current.id},data:{title,weekday:rule.weekday,localStartMinutes:rule.localStartMinutes,durationMinutes:rule.durationMinutes,startsOn:dateOnly(rule.startsOn),endsOn:dateOnly(rule.endsOn),version:{increment:1}}});updatedSchedules++;}
            }else if(rule.active!==false){await tx.groupScheduleRule.create({data:{id:randomUUID(),groupId:g.id,title:rule.title??null,weekday:rule.weekday,localStartMinutes:rule.localStartMinutes,durationMinutes:rule.durationMinutes,startsOn:dateOnly(rule.startsOn),endsOn:dateOnly(rule.endsOn),updatedAt:new Date()}});added++;}
          }
        }
        const data:any={version:{increment:1},placeId:targetPlaceId,teacherUserId:targetTeacherId};
        for(const k of ["name","subject","educationStage","gradeLevel","academicYear","scheduleMode","capacity","status"]){if((body as any)[k]!==undefined)data[k]=(body as any)[k];}
        if(body.name!==undefined)data.normalizedName=normalizeGroupName(body.name);
        const updatedGroup=await tx.studyGroup.update({where:{id:g.id},data});
        return {updatedGroup,scheduleSummary:{added,updated:updatedSchedules,archived}};
      });
    });
    await audit(auth.user.id,"GROUP_UPDATED","GROUP",g.id,targetPlaceId,{expectedVersion:body.expectedVersion,previousPlaceId:g.placeId,placeId:targetPlaceId,previousTeacherUserId:g.teacherUserId,teacherUserId:targetTeacherId});
    if(syncRequested)await audit(auth.user.id,"GROUP_SCHEDULES_SYNCED","GROUP",g.id,targetPlaceId,result.scheduleSummary);
    res.json({data:await loadGroup(g.id)});
  }catch(e:any){if(String(e?.message).toLowerCase().includes("unique"))throw conflict("GROUP_NAME_EXISTS","اسم المجموعة مستخدم في المكان");throw e;}
});

groupRouter.post("/groups/:id/archive",async(req,res)=>{ const auth=req.auth!,body=z.object({reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1)}).parse(req.body),g=await loadGroup(req.params.id); assertPlaceMutation(auth,"GROUPS_ARCHIVE",g.placeId); if(g.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل المجموعة بواسطة مستخدم آخر"); const leftAt=new Date();await getPrisma().$transaction([getPrisma().studyGroup.update({where:{id:g.id},data:{status:"ARCHIVED",archiveReason:body.reason,archivedAt:leftAt,version:{increment:1}}}),getPrisma().groupMembership.updateMany({where:{groupId:g.id,leftAt:null},data:{leftAt}}),getPrisma().groupMembershipPeriod.updateMany({where:{groupId:g.id,leftAt:null},data:{leftAt}}),getPrisma().groupScheduleRule.updateMany({where:{groupId:g.id,status:"ACTIVE"},data:{status:"ARCHIVED"}})]); await audit(auth.user.id,"GROUP_ARCHIVED","GROUP",g.id,g.placeId,{reason:body.reason}); res.json({data:{ok:true}}); });

groupRouter.delete("/groups/:id",async(req,res)=>{
  const auth=req.auth!,body=z.object({reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1)}).parse(req.body??{}),g=await loadGroup(req.params.id);
  assertPlaceMutation(auth,"GROUPS_ARCHIVE",g.placeId);
  if(g.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل المجموعة بواسطة مستخدم آخر");
  const prisma=getPrisma();
  const deleted=await prisma.$transaction(async tx=>{
    const current=await tx.studyGroup.findUnique({where:{id:g.id},select:{id:true,name:true,placeId:true,status:true,version:true}});
    if(!current)throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة");
    if(current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل المجموعة بواسطة مستخدم آخر");
    const safety=await groupDeletionSafety(tx,g.id);
    if(!safety.canDelete)throw conflict("GROUP_DELETE_BLOCKED_HISTORY","لا يمكن حذف المجموعة نهائيًا لأن لها تاريخًا تشغيليًا؛ استخدم الأرشفة للحفاظ على السجل");
    await tx.studyGroup.delete({where:{id:g.id}});
    return current;
  });
  await audit(auth.user.id,"GROUP_DELETED","GROUP",deleted.id,deleted.placeId,{reason:body.reason,name:deleted.name,previousStatus:deleted.status,hardDelete:true});
  res.json({data:{ok:true,id:deleted.id}});
});

groupRouter.post("/groups/:id/students/:studentId",async(req,res)=>{await membershipSerial.run(`group-membership:${req.params.id}`,async()=>{ const auth=req.auth!,g=await loadGroup(req.params.id); assertPlaceMutation(auth,"GROUPS_ASSIGN_STUDENT",g.placeId); if(g.status!=="ACTIVE")throw conflict("GROUP_NOT_ACTIVE","المجموعة غير نشطة"); const prisma=getPrisma(),s=await prisma.student.findUnique({where:{id:req.params.studentId}}); if(!s||s.status!=="ACTIVE")throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود أو مؤرشف"); if(s.placeId!==g.placeId)throw conflict("PLACE_MISMATCH","الطالب والمجموعة يجب أن يكونا في نفس المكان"); assertStudentMatchesGroup(s,g); const existing=await prisma.groupMembership.findUnique({where:{groupId_studentId:{groupId:g.id,studentId:s.id}}}); if(existing?.leftAt===null){res.json({data:{groupId:g.id,studentId:s.id,enrolled:true,duplicate:true}});return;} const count=await prisma.groupMembership.count({where:{groupId:g.id,leftAt:null}}); if(count>=g.capacity)throw conflict("GROUP_FULL","المجموعة مكتملة"); const enrolledAt=new Date();await prisma.$transaction(async tx=>{await tx.groupMembership.upsert({where:{groupId_studentId:{groupId:g.id,studentId:s.id}},create:{groupId:g.id,studentId:s.id,enrolledAt},update:{leftAt:null,enrolledAt}});await tx.groupMembershipPeriod.create({data:{id:randomUUID(),groupId:g.id,studentId:s.id,enrolledAt}});}); await audit(auth.user.id,"GROUP_STUDENT_ADDED","GROUP",g.id,g.placeId,{studentId:s.id}); res.json({data:{groupId:g.id,studentId:s.id,enrolled:true,duplicate:false}}); }); });

groupRouter.post("/groups/:id/students/:studentId/transfer",async(req,res)=>{
  const body=z.object({sourceGroupId:z.string().uuid()}).parse(req.body);
  await membershipSerial.run(`student-membership:${req.params.studentId}`,async()=>{
    const auth=req.auth!,prisma=getPrisma(),target=await loadGroup(req.params.id);
    if(body.sourceGroupId===target.id)throw badRequest("TRANSFER_SAME_GROUP","المجموعة المصدر والهدف يجب أن تكونا مختلفتين");
    const source=await loadGroup(body.sourceGroupId);
    assertPlaceMutation(auth,"GROUPS_ASSIGN_STUDENT",source.placeId); assertPlaceMutation(auth,"GROUPS_ASSIGN_STUDENT",target.placeId);
    if(target.status!=="ACTIVE")throw conflict("GROUP_NOT_ACTIVE","المجموعة المستهدفة غير نشطة");
    if(source.placeId!==target.placeId)throw conflict("PLACE_MISMATCH","النقل بين المجموعات يتطلب أن تكونا في نفس المكان التشغيلي");
    const student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student||student.status!=="ACTIVE")throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود أو مؤرشف");if(student.placeId!==target.placeId)throw conflict("PLACE_MISMATCH","الطالب والمجموعة المستهدفة يجب أن يكونا في نفس المكان");assertStudentMatchesGroup(student,target);
    const sourceMembership=await prisma.groupMembership.findUnique({where:{groupId_studentId:{groupId:source.id,studentId:student.id}}});if(!sourceMembership||sourceMembership.leftAt!==null)throw notFound("MEMBERSHIP_NOT_FOUND","الطالب غير منضم حاليًا للمجموعة المصدر");
    const targetMembership=await prisma.groupMembership.findUnique({where:{groupId_studentId:{groupId:target.id,studentId:student.id}}});if(targetMembership?.leftAt===null)throw conflict("TARGET_MEMBERSHIP_EXISTS","الطالب منضم بالفعل للمجموعة المستهدفة");
    const leftAt=new Date(),enrolledAt=new Date();
    await prisma.$transaction(async tx=>{
      const count=await tx.groupMembership.count({where:{groupId:target.id,leftAt:null}});if(count>=target.capacity)throw conflict("GROUP_FULL","المجموعة المستهدفة مكتملة");
      const closed=await tx.groupMembership.updateMany({where:{groupId:source.id,studentId:student.id,leftAt:null},data:{leftAt}});if(closed.count!==1)throw conflict("MEMBERSHIP_CHANGED","تغيرت عضوية الطالب أثناء عملية النقل؛ أعد المحاولة");
      const closedPeriods=await tx.groupMembershipPeriod.updateMany({where:{groupId:source.id,studentId:student.id,leftAt:null},data:{leftAt}});if(closedPeriods.count<1)throw conflict("MEMBERSHIP_PERIOD_MISSING","لا توجد فترة عضوية نشطة للمجموعة المصدر؛ لم يتم تنفيذ النقل");
      await tx.groupMembership.upsert({where:{groupId_studentId:{groupId:target.id,studentId:student.id}},create:{groupId:target.id,studentId:student.id,enrolledAt},update:{leftAt:null,enrolledAt}});
      await tx.groupMembershipPeriod.create({data:{id:randomUUID(),groupId:target.id,studentId:student.id,enrolledAt}});
    });
    await audit(auth.user.id,"GROUP_STUDENT_TRANSFERRED_OUT","GROUP",source.id,source.placeId,{studentId:student.id,targetGroupId:target.id});
    await audit(auth.user.id,"GROUP_STUDENT_TRANSFERRED_IN","GROUP",target.id,target.placeId,{studentId:student.id,sourceGroupId:source.id});
    res.json({data:{studentId:student.id,sourceGroupId:source.id,targetGroupId:target.id,transferred:true}});
  });
});

groupRouter.delete("/groups/:id/students/:studentId",async(req,res)=>{ const auth=req.auth!,g=await loadGroup(req.params.id); assertPlaceMutation(auth,"GROUPS_ASSIGN_STUDENT",g.placeId); const prisma=getPrisma(),leftAt=new Date();const result=await prisma.$transaction(async tx=>{const current=await tx.groupMembership.updateMany({where:{groupId:g.id,studentId:req.params.studentId,leftAt:null},data:{leftAt}});if(current.count)await tx.groupMembershipPeriod.updateMany({where:{groupId:g.id,studentId:req.params.studentId,leftAt:null},data:{leftAt}});return current;}); if(!result.count)throw notFound("MEMBERSHIP_NOT_FOUND","الطالب غير منضم حاليًا للمجموعة"); await audit(auth.user.id,"GROUP_STUDENT_REMOVED","GROUP",g.id,g.placeId,{studentId:req.params.studentId}); res.json({data:{ok:true}}); });

groupRouter.post("/groups/:id/schedules",async(req,res)=>{ const auth=req.auth!,body=scheduleSchema.parse(req.body),g=await loadGroup(req.params.id); assertPlaceMutation(auth,"SCHEDULING_MANAGE",g.placeId); if(g.scheduleMode!=="FIXED")throw conflict("GROUP_SCHEDULE_MODE_CONFLICT","حوّل نظام مواعيد المجموعة إلى ثابت قبل إضافة موعد أسبوعي متكرر"); const teacher=g.teacherUserId??auth.user.id; await withTeacherScheduleLocks([teacher],async()=>{await assertTeacherRuleWindowAvailable(teacher,body); const r=await getPrisma().groupScheduleRule.create({data:{id:randomUUID(),groupId:g.id,title:body.title??null,weekday:body.weekday,localStartMinutes:body.localStartMinutes,durationMinutes:body.durationMinutes,startsOn:dateOnly(body.startsOn),endsOn:dateOnly(body.endsOn),updatedAt:new Date()}}); await audit(auth.user.id,"GROUP_SCHEDULE_ADDED","GROUP",g.id,g.placeId,{scheduleId:r.id}); res.status(201).json({data:r});}); });

groupRouter.patch("/groups/:id/schedules/:scheduleId",async(req,res)=>{
  const auth=req.auth!, prisma=getPrisma(), g=await loadGroup(req.params.id);
  assertPlaceMutation(auth,"SCHEDULING_MANAGE",g.placeId);
  const body=z.object({title:z.string().trim().max(160).nullable().optional(),weekday:z.number().int().min(0).max(6).optional(),localStartMinutes:z.number().int().min(0).max(1439).optional(),durationMinutes:z.number().int().min(15).max(720).optional(),startsOn:z.string().date().optional(),endsOn:z.string().date().optional(),reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1)}).parse(req.body);
  const teacher=g.teacherUserId??auth.user.id;
  await withTeacherScheduleLocks([teacher],async()=>{
    const current=await prisma.groupScheduleRule.findFirst({where:{id:req.params.scheduleId,groupId:g.id,status:"ACTIVE"}});
    if(!current) throw notFound("SCHEDULE_RULE_NOT_FOUND","الموعد غير موجود");
    if(current.version!==body.expectedVersion) throw conflict("VERSION_CONFLICT","تم تعديل الموعد بواسطة مستخدم آخر");
    const merged={title:body.title===null?undefined:(body.title??current.title??undefined),weekday:body.weekday??current.weekday,localStartMinutes:body.localStartMinutes??current.localStartMinutes,durationMinutes:body.durationMinutes??current.durationMinutes,startsOn:body.startsOn??current.startsOn.toISOString().slice(0,10),endsOn:body.endsOn??current.endsOn.toISOString().slice(0,10)};
    await assertTeacherRuleWindowAvailable(teacher,merged,{excludeRuleId:current.id});
    const data:any={version:{increment:1}};for(const k of ["weekday","localStartMinutes","durationMinutes"]){if((body as any)[k]!==undefined)data[k]=(body as any)[k];}if(body.title!==undefined)data.title=body.title;if(body.startsOn!==undefined)data.startsOn=dateOnly(body.startsOn);if(body.endsOn!==undefined)data.endsOn=dateOnly(body.endsOn);
    const updated=await prisma.groupScheduleRule.update({where:{id:current.id},data});
    await audit(auth.user.id,"GROUP_SCHEDULE_UPDATED","GROUP",g.id,g.placeId,{scheduleId:current.id,reason:body.reason,expectedVersion:body.expectedVersion});
    res.json({data:updated});
  });
});

groupRouter.delete("/groups/:id/schedules/:scheduleId",async(req,res)=>{
  const auth=req.auth!, prisma=getPrisma(), g=await loadGroup(req.params.id);
  assertPlaceMutation(auth,"SCHEDULING_MANAGE",g.placeId);
  const body=z.object({reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1)}).parse(req.body??{});
  const current=await prisma.groupScheduleRule.findFirst({where:{id:req.params.scheduleId,groupId:g.id,status:"ACTIVE"}});if(!current)throw notFound("SCHEDULE_RULE_NOT_FOUND","الموعد غير موجود");if(current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل الموعد بواسطة مستخدم آخر");
  const updated=await prisma.groupScheduleRule.update({where:{id:current.id},data:{status:"ARCHIVED",version:{increment:1}}});
  await audit(auth.user.id,"GROUP_SCHEDULE_ARCHIVED","GROUP",g.id,g.placeId,{scheduleId:current.id,reason:body.reason});res.json({data:updated});
});
