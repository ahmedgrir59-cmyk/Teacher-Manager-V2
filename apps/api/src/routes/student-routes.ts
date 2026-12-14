import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { KeyedSerialExecutor, computeStudentServiceState, educationStages, educationStageForGradeLevel, isGradeLevelForEducationStage, normalizeArabicSearch, normalizePhone, type EducationStage } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertPermission, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { badRequest, conflict, notFound } from "../http-error.js";
import { getRuntimeEntitlement } from "../runtime-entitlement.js";
import { identifyStudent } from "../student-identification.js";
import { createRtlXlsx } from "../xlsx.js";

export const studentRouter=Router(); studentRouter.use(requireAuth);
const studentCreateSerial=new KeyedSerialExecutor();
const studentServiceActivationSerial=new KeyedSerialExecutor();
const studentFields=z.object({fullName:z.string().trim().min(2).max(160),studentCode:z.string().trim().min(2).max(50).regex(/^[A-Za-z0-9_-]+$/).optional(),phone:z.string().trim().max(30).optional(),guardianName:z.string().trim().min(2).max(160).optional(),guardianPhone:z.string().trim().max(30).optional(),guardianEmail:z.string().trim().email().max(254).optional(),gradeLevel:z.string().trim().max(120).optional(),academicYear:z.string().trim().max(40).optional()});
const createSchema=studentFields.extend({placeId:z.string().uuid(),educationStage:z.enum(educationStages).optional(),groupId:z.string().uuid().optional()});
const updateSchema=studentFields.partial().extend({educationStage:z.enum(educationStages).optional(),expectedVersion:z.number().int().min(1)});

function assertCanonicalStudentAcademic(educationStage:EducationStage|null|undefined,gradeLevel:string|null|undefined){
  if(educationStage&&(!gradeLevel||!isGradeLevelForEducationStage(educationStage,gradeLevel))) throw badRequest("STUDENT_STAGE_GRADE_MISMATCH","المرحلة التعليمية والصف الدراسي غير متوافقين");
}
function mapStudent(row:any){ return {...row,educationStage:educationStageForGradeLevel(row.gradeLevel),operationalServicesEnabled:row.serviceStatus==="ACTIVE"||row.serviceStatus==="GRACE"}; }
function studentWaitingWhere(placeId:string,search:string){
  const where:any={placeId,status:"ACTIVE",serviceSlotOrdinal:null,serviceStatus:"PENDING_PAYMENT"};
  if(search){
    const n=normalizeArabicSearch(search),phone=normalizePhone(search),email=search.toLowerCase();
    const or:any[]=[{id:search},{normalizedName:{contains:n}},{studentCode:{contains:search.toUpperCase()}},{guardianName:{contains:search}},{guardianEmail:{contains:email}}];
    if(phone)or.push({guardianPhone:{contains:phone}},{phone:{contains:phone}});
    where.OR=or;
  }
  return where;
}

studentRouter.post("/students",async(req,res)=>{
  const body=createSchema.parse(req.body);
  await studentCreateSerial.run("student-create",async()=>{
    const auth=req.auth!; assertPlaceMutation(auth,"STUDENTS_CREATE",body.placeId); const prisma=getPrisma();
    const place=await prisma.place.findFirst({where:{id:body.placeId,status:"ACTIVE"}}); if(!place) throw notFound("PLACE_NOT_FOUND","المكان غير موجود أو غير نشط");
    const targetGroup=body.groupId?await prisma.studyGroup.findUnique({where:{id:body.groupId}}):null;
    if(body.groupId&&!targetGroup) throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة");
    if(targetGroup){
      assertPlaceMutation(auth,"GROUPS_ASSIGN_STUDENT",targetGroup.placeId);
      if(targetGroup.status!=="ACTIVE") throw conflict("GROUP_NOT_ACTIVE","المجموعة غير نشطة");
      if(targetGroup.placeId!==body.placeId) throw conflict("PLACE_MISMATCH","الطالب والمجموعة يجب أن يكونا في نفس المكان");
    }
    const effectiveGradeLevel=body.gradeLevel??targetGroup?.gradeLevel??null;
    const effectiveStage=(body.educationStage??targetGroup?.educationStage??educationStageForGradeLevel(effectiveGradeLevel)) as EducationStage|null;
    assertCanonicalStudentAcademic(body.educationStage,effectiveGradeLevel);
    if(targetGroup?.educationStage&&effectiveStage&&targetGroup.educationStage!==effectiveStage) throw conflict("STUDENT_GROUP_ACADEMIC_MISMATCH","المرحلة التعليمية للطالب لا تطابق المجموعة");
    if(targetGroup?.gradeLevel&&effectiveGradeLevel&&targetGroup.gradeLevel!==effectiveGradeLevel) throw conflict("STUDENT_GROUP_ACADEMIC_MISMATCH","الصف الدراسي للطالب لا يطابق المجموعة");
    if(!getRuntimeEntitlement()) throw conflict("ENTITLEMENT_CONTEXT_REQUIRED","لا توجد جلسة ترخيص تشغيلية");
    const max=await prisma.student.aggregate({_max:{activationOrdinal:true}}); const activationOrdinal=(max._max.activationOrdinal??0)+1;
    const serviceStatus="PENDING_PAYMENT";
    const code=(body.studentCode??`STU-${String(activationOrdinal).padStart(6,"0")}`).toUpperCase();
    const enrolledAt=new Date();
    try {
      const student=await prisma.$transaction(async tx=>{
        if(targetGroup){const count=await tx.groupMembership.count({where:{groupId:targetGroup.id,leftAt:null}});if(count>=targetGroup.capacity)throw conflict("GROUP_FULL","المجموعة مكتملة");}
        const created=await tx.student.create({data:{id:randomUUID(),studentCode:code,fullName:body.fullName,normalizedName:normalizeArabicSearch(body.fullName),phone:body.phone?normalizePhone(body.phone):null,guardianName:body.guardianName??null,guardianPhone:body.guardianPhone?normalizePhone(body.guardianPhone):null,guardianEmail:body.guardianEmail?.toLowerCase()??null,gradeLevel:effectiveGradeLevel,academicYear:body.academicYear??null,placeId:body.placeId,activationOrdinal,serviceStatus,updatedAt:new Date()}});
        if(targetGroup){await tx.groupMembership.create({data:{groupId:targetGroup.id,studentId:created.id,enrolledAt}});await tx.groupMembershipPeriod.create({data:{id:randomUUID(),groupId:targetGroup.id,studentId:created.id,enrolledAt}});}
        return created;
      });
      await audit(auth.user.id,"STUDENT_CREATED","STUDENT",student.id,student.placeId,{studentCode:student.studentCode,serviceStatus,activationOrdinal,groupId:targetGroup?.id??null});
      if(targetGroup)await audit(auth.user.id,"GROUP_STUDENT_ADDED","GROUP",targetGroup.id,targetGroup.placeId,{studentId:student.id,createdWithStudent:true});
      res.status(201).json({data:mapStudent(student)});
    } catch(e:any){ if(String(e?.message).toLowerCase().includes("unique")) throw conflict("STUDENT_CODE_EXISTS","كود الطالب مستخدم بالفعل"); throw e; }
  });
});


const importRowSchema=z.object({...studentFields.shape,rowNumber:z.number().int().min(2).max(1000000)});
const importSchema=z.object({placeId:z.string().uuid(),rows:z.array(importRowSchema).min(1).max(1000)});

type ImportRow=z.infer<typeof importRowSchema>;
async function planStudentImport(placeId:string,rows:ImportRow[]){
  const prisma=getPrisma(),max=await prisma.student.aggregate({_max:{activationOrdinal:true}}),start=(max._max.activationOrdinal??0)+1;
  const planned=rows.map((row,index)=>{const activationOrdinal=start+index,studentCode=(row.studentCode??`STU-${String(activationOrdinal).padStart(6,"0")}`).toUpperCase();return {...row,activationOrdinal,studentCode};});
  const errors:{rowNumber:number;studentCode:string;message:string}[]=[];
  const seen=new Map<string,number>();
  for(const row of planned){const previous=seen.get(row.studentCode);if(previous!==undefined){errors.push({rowNumber:row.rowNumber,studentCode:row.studentCode,message:`الكود مكرر داخل الملف مع الصف ${previous}`});}else seen.set(row.studentCode,row.rowNumber);}
  const codes=[...new Set(planned.map(r=>r.studentCode))];
  if(codes.length){const existing=await prisma.student.findMany({where:{studentCode:{in:codes}},select:{studentCode:true}}),existingCodes=new Set(existing.map(x=>x.studentCode));for(const row of planned)if(existingCodes.has(row.studentCode))errors.push({rowNumber:row.rowNumber,studentCode:row.studentCode,message:"كود الطالب مستخدم بالفعل"});}
  return {planned,errors};
}

studentRouter.post("/students/import/validate",async(req,res)=>{
  const auth=req.auth!,body=importSchema.parse(req.body);assertPlaceMutation(auth,"STUDENTS_CREATE",body.placeId);const prisma=getPrisma();
  const place=await prisma.place.findFirst({where:{id:body.placeId,status:"ACTIVE"}});if(!place)throw notFound("PLACE_NOT_FOUND","المكان غير موجود أو غير نشط");
  const {planned,errors}=await planStudentImport(body.placeId,body.rows);
  res.json({data:{valid:errors.length===0,count:planned.length,errors,preview:planned.slice(0,20).map(r=>({rowNumber:r.rowNumber,fullName:r.fullName,studentCode:r.studentCode,phone:r.phone??null,gradeLevel:r.gradeLevel??null,academicYear:r.academicYear??null}))}});
});

studentRouter.post("/students/import/commit",async(req,res)=>{
  const auth=req.auth!,body=importSchema.parse(req.body);assertPlaceMutation(auth,"STUDENTS_CREATE",body.placeId);const prisma=getPrisma();
  const place=await prisma.place.findFirst({where:{id:body.placeId,status:"ACTIVE"}});if(!place)throw notFound("PLACE_NOT_FOUND","المكان غير موجود أو غير نشط");
  if(!getRuntimeEntitlement())throw conflict("ENTITLEMENT_CONTEXT_REQUIRED","لا توجد جلسة ترخيص تشغيلية");
  await studentCreateSerial.run("student-create",async()=>{
    const {planned,errors}=await planStudentImport(body.placeId,body.rows);if(errors.length)throw badRequest("STUDENT_IMPORT_INVALID","يوجد صفوف غير صالحة للاستيراد",{errors});
    const created=await prisma.$transaction(async tx=>{
      const saved=[] as any[];
      for(const row of planned){const id=randomUUID(),serviceStatus="PENDING_PAYMENT";const student=await tx.student.create({data:{id,studentCode:row.studentCode,fullName:row.fullName,normalizedName:normalizeArabicSearch(row.fullName),phone:row.phone?normalizePhone(row.phone):null,guardianName:row.guardianName??null,guardianPhone:row.guardianPhone?normalizePhone(row.guardianPhone):null,guardianEmail:row.guardianEmail?.toLowerCase()??null,gradeLevel:row.gradeLevel??null,academicYear:row.academicYear??null,placeId:body.placeId,activationOrdinal:row.activationOrdinal,serviceStatus,updatedAt:new Date()}});await tx.auditLog.create({data:{id:randomUUID(),actorId:auth.user.id,eventType:"STUDENT_IMPORTED",entityType:"STUDENT",entityId:id,placeId:body.placeId,payload:JSON.stringify({rowNumber:row.rowNumber,studentCode:row.studentCode,serviceStatus,activationOrdinal:row.activationOrdinal})}});saved.push(student);}
      await tx.auditLog.create({data:{id:randomUUID(),actorId:auth.user.id,eventType:"STUDENT_IMPORT_BATCH",entityType:"PLACE",entityId:body.placeId,placeId:body.placeId,payload:JSON.stringify({count:saved.length})}});return saved;
    });
    res.status(201).json({data:{count:created.length,students:created.map(mapStudent)}});
  });
});

studentRouter.get("/students/service-waiting",async(req,res)=>{
  const auth=req.auth!,query=z.object({
    placeId:z.string().uuid(),
    search:z.string().trim().max(300).optional().default(""),
    limit:z.coerce.number().int().min(1).max(200).optional().default(50),
    offset:z.coerce.number().int().min(0).max(1000000).optional().default(0)
  }).parse(req.query);
  assertPlaceView(auth,"STUDENTS_VIEW",query.placeId);
  assertPermission(auth,"STUDENTS_SERVICE_ACTIVATE");
  const prisma=getPrisma(),where=studentWaitingWhere(query.placeId,query.search);
  const [total,rows]=await Promise.all([
    prisma.student.count({where}),
    prisma.student.findMany({where,orderBy:[{activationOrdinal:"asc"},{fullName:"asc"}],skip:query.offset,take:query.limit})
  ]);
  res.json({data:{total,limit:query.limit,offset:query.offset,rows:rows.map(mapStudent)}});
});

studentRouter.get("/students/service-waiting.xlsx",async(req,res)=>{
  const auth=req.auth!,query=z.object({
    placeId:z.string().uuid(),
    search:z.string().trim().max(300).optional().default("")
  }).parse(req.query);
  assertPlaceView(auth,"STUDENTS_VIEW",query.placeId);
  assertPermission(auth,"STUDENTS_SERVICE_ACTIVATE");
  const prisma=getPrisma(),where=studentWaitingWhere(query.placeId,query.search);
  const [place,rows]=await Promise.all([
    prisma.place.findUnique({where:{id:query.placeId},select:{name:true}}),
    prisma.student.findMany({
      where,
      orderBy:[{activationOrdinal:"asc"},{fullName:"asc"}],
      select:{studentCode:true,fullName:true,phone:true,guardianName:true,guardianPhone:true,guardianEmail:true,gradeLevel:true,academicYear:true,activationOrdinal:true,createdAt:true}
    })
  ]);
  if(!place) throw notFound("PLACE_NOT_FOUND","المكان غير موجود");
  const workbookRows=rows.map(row=>({
    studentCode:row.studentCode,
    fullName:row.fullName,
    phone:row.phone??"",
    guardianName:row.guardianName??"",
    guardianPhone:row.guardianPhone??"",
    guardianEmail:row.guardianEmail??"",
    gradeLevel:row.gradeLevel??"",
    academicYear:row.academicYear??"",
    activationOrdinal:row.activationOrdinal,
    createdAt:row.createdAt.toISOString()
  }));
  const buffer=createRtlXlsx("بانتظار التفعيل",[
    {header:"كود الطالب",key:"studentCode",width:18},
    {header:"اسم الطالب",key:"fullName",width:28},
    {header:"هاتف الطالب",key:"phone",width:18},
    {header:"اسم ولي الأمر",key:"guardianName",width:26},
    {header:"هاتف ولي الأمر",key:"guardianPhone",width:18},
    {header:"بريد ولي الأمر",key:"guardianEmail",width:30},
    {header:"الصف",key:"gradeLevel",width:22},
    {header:"العام الدراسي",key:"academicYear",width:16},
    {header:"ترتيب التسجيل",key:"activationOrdinal",width:14},
    {header:"تاريخ التسجيل",key:"createdAt",width:24}
  ],workbookRows);
  await audit(auth.user.id,"STUDENT_SERVICE_WAITING_EXPORTED","PLACE",query.placeId,query.placeId,{count:rows.length,search:query.search||null});
  const filename=`students-waiting-${new Date().toISOString().slice(0,10)}.xlsx`;
  res.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition",`attachment; filename="${filename}"`);
  res.send(buffer);
});

studentRouter.get("/students/service-capacity",async(req,res)=>{
  const auth=req.auth!; assertPermission(auth,"STUDENTS_SERVICE_ACTIVATE"); const entitlement=getRuntimeEntitlement(); if(!entitlement) throw conflict("ENTITLEMENT_CONTEXT_REQUIRED","لا توجد جلسة ترخيص تشغيلية"); const prisma=getPrisma();
  const [assignedSlots,maxSlotRow,waitingActiveStudents,enabledAssigned,pendingAssigned]=await Promise.all([
    prisma.student.count({where:{serviceSlotOrdinal:{not:null}}}),
    prisma.student.aggregate({_max:{serviceSlotOrdinal:true}}),
    prisma.student.count({where:{status:"ACTIVE",serviceSlotOrdinal:null,serviceStatus:"PENDING_PAYMENT"}}),
    prisma.student.count({where:{serviceSlotOrdinal:{not:null},serviceStatus:{in:["ACTIVE","GRACE"]}}}),
    prisma.student.count({where:{serviceSlotOrdinal:{not:null},serviceStatus:"PENDING_PAYMENT"}})
  ]);
  const paidStudentSlots=entitlement.paidStudentSlots,graceStudentSlots=entitlement.graceStudentSlots,totalStudentSlots=paidStudentSlots+graceStudentSlots,highestAssignedSlot=maxSlotRow._max.serviceSlotOrdinal??0;
  res.json({data:{paidStudentSlots,graceStudentSlots,totalStudentSlots,assignedSlots,highestAssignedSlot,availableSlots:Math.max(totalStudentSlots-highestAssignedSlot,0),capacityShortfall:Math.max(highestAssignedSlot-totalStudentSlots,0),waitingActiveStudents,enabledAssigned,pendingAssigned}});
});

studentRouter.post("/students/service-activation",async(req,res)=>{
  const auth=req.auth!,body=z.object({studentIds:z.array(z.string().uuid()).min(1).max(1000)}).parse(req.body),entitlement=getRuntimeEntitlement(); if(!entitlement) throw conflict("ENTITLEMENT_CONTEXT_REQUIRED","لا توجد جلسة ترخيص تشغيلية");
  const studentIds=[...new Set(body.studentIds)];
  await studentServiceActivationSerial.run("student-service-slots",async()=>{
    const prisma=getPrisma(),rows=await prisma.student.findMany({where:{id:{in:studentIds}}}),byId=new Map(rows.map(row=>[row.id,row]));
    if(rows.length!==studentIds.length) throw notFound("STUDENT_NOT_FOUND","يوجد طالب غير موجود");
    const ordered=studentIds.map(id=>byId.get(id)!);
    for(const student of ordered){assertPlaceMutation(auth,"STUDENTS_SERVICE_ACTIVATE",student.placeId);if(student.status!=="ACTIVE")throw conflict("STUDENT_NOT_ACTIVE","لا يمكن تفعيل خدمة طالب غير نشط");if(student.serviceStatus==="REVOKED")throw conflict("STUDENT_SERVICE_REVOKED","خدمة الطالب ملغاة ولا يمكن تفعيلها");}
    const toAssign=ordered.filter(student=>student.serviceSlotOrdinal===null),maxSlotRow=await prisma.student.aggregate({_max:{serviceSlotOrdinal:true}}),highestAssignedSlot=maxSlotRow._max.serviceSlotOrdinal??0,totalStudentSlots=entitlement.paidStudentSlots+entitlement.graceStudentSlots;
    if(highestAssignedSlot+toAssign.length>totalStudentSlots) throw conflict("STUDENT_SERVICE_CAPACITY_EXCEEDED","لا توجد مقاعد خدمة كافية لتفعيل الطلاب المحددين");
    const assignedAt=new Date();
    const updated=await prisma.$transaction(async tx=>{const result=[] as any[];let nextSlot=highestAssignedSlot;for(const student of ordered){if(student.serviceSlotOrdinal!==null){result.push(student);continue;}nextSlot+=1;const serviceStatus=computeStudentServiceState(nextSlot,entitlement.paidStudentSlots,entitlement.graceStudentSlots);const changed=await tx.student.updateMany({where:{id:student.id,status:"ACTIVE",serviceSlotOrdinal:null,serviceStatus:{not:"REVOKED"}},data:{serviceSlotOrdinal:nextSlot,serviceSlotAssignedAt:assignedAt,serviceStatus,version:{increment:1}}});if(changed.count!==1)throw conflict("STUDENT_SERVICE_ACTIVATION_CONFLICT","تغيرت بيانات الطالب أثناء التفعيل، حاول مرة أخرى");const row=await tx.student.findUnique({where:{id:student.id}});if(!row)throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود");await tx.auditLog.create({data:{id:randomUUID(),actorId:auth.user.id,eventType:"STUDENT_SERVICE_SLOT_ASSIGNED",entityType:"STUDENT",entityId:student.id,placeId:student.placeId,payload:JSON.stringify({serviceSlotOrdinal:nextSlot,serviceStatus,assignedAt:assignedAt.toISOString()})}});result.push(row);}return result;});
    res.json({data:{activatedCount:toAssign.length,alreadyAssignedCount:ordered.length-toAssign.length,students:updated.map(mapStudent)}});
  });
});

studentRouter.post("/students/identify",async(req,res)=>{const auth=req.auth!,body=z.object({credential:z.string().trim().min(1).max(300)}).parse(req.body);assertPermission(auth,"STUDENTS_VIEW");const identified=await identifyStudent(body.credential);assertPlaceView(auth,"STUDENTS_VIEW",identified.student.placeId);res.json({data:{student:mapStudent(identified.student),viaCard:identified.viaCard}});});

studentRouter.get("/students",async(req,res)=>{
  const auth=req.auth!, prisma=getPrisma(); const search=String(req.query.search??"").trim(), placeId=String(req.query.placeId??"").trim();
  if(placeId) assertPlaceView(auth,"STUDENTS_VIEW",placeId); else if(auth.user.role!=="OWNER" && !auth.permissions.includes("STUDENTS_VIEW" as any)) assertPlaceView(auth,"STUDENTS_VIEW",auth.accessiblePlaceIds[0]??"");
  const allowed=auth.user.role==="OWNER"?undefined:auth.accessiblePlaceIds;
  const where:any={}; if(placeId) where.placeId=placeId; else if(allowed) where.placeId={in:allowed};
  if(search){ const n=normalizeArabicSearch(search), phone=normalizePhone(search), email=search.toLowerCase(); where.OR=[{id:search},{normalizedName:{contains:n}},{studentCode:{contains:search.toUpperCase()}},{guardianName:{contains:search}},{guardianEmail:{contains:email}},{guardianPhone:{contains:phone}},{phone:{contains:phone}}]; }
  const rows=await prisma.student.findMany({where,orderBy:[{status:"asc"},{fullName:"asc"}],take:300}); res.json({data:rows.map(mapStudent)});
});

studentRouter.get("/students/:id",async(req,res)=>{
  const auth=req.auth!, prisma=getPrisma(); const s=await prisma.student.findUnique({where:{id:req.params.id},include:{place:true,memberships:{where:{leftAt:null},include:{group:{include:{place:true,scheduleRules:{where:{status:"ACTIVE"},orderBy:[{weekday:"asc"},{localStartMinutes:"asc"}]},_count:{select:{memberships:{where:{leftAt:null}}}}}}}}}}); if(!s) throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود"); assertPlaceView(auth,"STUDENTS_VIEW",s.placeId); res.json({data:{...mapStudent(s),groups:s.memberships.map(m=>m.group)}});
});

studentRouter.get("/students/:id/timeline",async(req,res)=>{ const auth=req.auth!, prisma=getPrisma(); const s=await prisma.student.findUnique({where:{id:req.params.id}}); if(!s) throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود"); assertPlaceView(auth,"STUDENTS_VIEW",s.placeId); const rows=await prisma.auditLog.findMany({where:{entityType:"STUDENT",entityId:s.id},orderBy:{createdAt:"desc"},take:200}); res.json({data:rows}); });

studentRouter.patch("/students/:id",async(req,res)=>{
  const auth=req.auth!, body=updateSchema.parse(req.body), prisma=getPrisma(); const s=await prisma.student.findUnique({where:{id:req.params.id}}); if(!s) throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود"); assertPlaceMutation(auth,"STUDENTS_UPDATE",s.placeId); if(s.status==="ARCHIVED") throw conflict("STUDENT_ARCHIVED","لا يمكن تعديل طالب مؤرشف"); if(s.version!==body.expectedVersion) throw conflict("VERSION_CONFLICT","تم تعديل الطالب بواسطة مستخدم آخر");
  const mergedGrade=body.gradeLevel===undefined?s.gradeLevel:body.gradeLevel; assertCanonicalStudentAcademic(body.educationStage,mergedGrade);
  const data:any={version:{increment:1}}; for(const k of ["fullName","studentCode","phone","guardianName","guardianPhone","guardianEmail","gradeLevel","academicYear"]){const v=(body as any)[k]; if(v!==undefined) data[k]=v;} if(body.fullName!==undefined)data.normalizedName=normalizeArabicSearch(body.fullName); if(body.phone!==undefined)data.phone=normalizePhone(body.phone); if(body.guardianPhone!==undefined)data.guardianPhone=normalizePhone(body.guardianPhone); if(body.guardianEmail!==undefined)data.guardianEmail=body.guardianEmail.toLowerCase(); if(body.studentCode!==undefined)data.studentCode=body.studentCode.toUpperCase();
  try { const updated=await prisma.student.update({where:{id:s.id},data}); await audit(auth.user.id,"STUDENT_UPDATED","STUDENT",s.id,s.placeId,{expectedVersion:body.expectedVersion}); res.json({data:mapStudent(updated)}); } catch(e:any){ if(String(e?.message).toLowerCase().includes("unique")) throw conflict("STUDENT_CODE_EXISTS","كود الطالب مستخدم بالفعل"); throw e; }
});

studentRouter.post("/students/:id/archive",async(req,res)=>{
  const auth=req.auth!, body=z.object({reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1)}).parse(req.body), prisma=getPrisma(); const s=await prisma.student.findUnique({where:{id:req.params.id}}); if(!s) throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود"); assertPlaceMutation(auth,"STUDENTS_ARCHIVE",s.placeId); if(s.version!==body.expectedVersion) throw conflict("VERSION_CONFLICT","تم تعديل الطالب بواسطة مستخدم آخر"); if(s.status!=="ARCHIVED"){const leftAt=new Date();await prisma.$transaction([prisma.student.update({where:{id:s.id},data:{status:"ARCHIVED",archiveReason:body.reason,archivedAt:leftAt,version:{increment:1}}}),prisma.groupMembership.updateMany({where:{studentId:s.id,leftAt:null},data:{leftAt}}),prisma.groupMembershipPeriod.updateMany({where:{studentId:s.id,leftAt:null},data:{leftAt}})]);} await audit(auth.user.id,"STUDENT_ARCHIVED","STUDENT",s.id,s.placeId,{reason:body.reason,activationOrdinal:s.activationOrdinal}); res.json({data:{ok:true,slotReleased:false}});
});

studentRouter.post("/students/:id/reactivate",async(req,res)=>{
 const auth=req.auth!, body=z.object({expectedVersion:z.number().int().min(1)}).parse(req.body), prisma=getPrisma(); const s=await prisma.student.findUnique({where:{id:req.params.id}}); if(!s) throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود"); assertPlaceMutation(auth,"STUDENTS_ARCHIVE",s.placeId); if(s.version!==body.expectedVersion) throw conflict("VERSION_CONFLICT","تم تعديل الطالب بواسطة مستخدم آخر"); const updated=await prisma.student.update({where:{id:s.id},data:{status:"ACTIVE",archiveReason:null,archivedAt:null,version:{increment:1}}}); await audit(auth.user.id,"STUDENT_REACTIVATED","STUDENT",s.id,s.placeId,{activationOrdinal:s.activationOrdinal,serviceStatus:s.serviceStatus}); res.json({data:mapStudent(updated)});
});
