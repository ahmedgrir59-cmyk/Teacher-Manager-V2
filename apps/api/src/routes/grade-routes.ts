import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { assertValidScore } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { conflict, notFound } from "../http-error.js";
import { assertOperationalStudent, identifyStudent } from "../student-identification.js";

export const gradeRouter = Router();
gradeRouter.use(requireAuth);
const requireGradesFeature=(_req:any,_res:any,next:any)=>{try{assertLicensedFeature("grades");next();}catch(e){next(e);}};
gradeRouter.use("/academics",requireGradesFeature);
gradeRouter.use("/groups/:groupId/assessments",requireGradesFeature);
const createAssessmentSchema = z.object({ title: z.string().trim().min(2).max(160), assessmentType: z.enum(["EXAM", "QUIZ", "ORAL", "OTHER"]).default("EXAM"), maxScore: z.number().positive().max(10000), assessmentDate: z.string().datetime() });

async function loadGroup(id: string) {
  const group = await getPrisma().studyGroup.findUnique({ where: { id } });
  if (!group) throw notFound("GROUP_NOT_FOUND", "المجموعة غير موجودة");
  return group;
}
async function loadAssessment(id: string) {
  const assessment = await getPrisma().assessment.findUnique({ where: { id }, include: { group: true } });
  if (!assessment) throw notFound("ASSESSMENT_NOT_FOUND", "الاختبار غير موجود");
  return assessment;
}

async function assertCurrentGroupStudent(groupId: string, studentId: string) {
  const membership = await getPrisma().groupMembership.findUnique({ where: { groupId_studentId: { groupId, studentId } } });
  if (!membership || membership.leftAt) throw conflict("ASSESSMENT_STUDENT_NOT_IN_GROUP", "الطالب غير منضم حاليًا للمجموعة");
}

gradeRouter.post("/groups/:groupId/assessments", async (req, res) => {
  const auth = req.auth!, group = await loadGroup(req.params.groupId), body = createAssessmentSchema.parse(req.body);
  assertPlaceMutation(auth, "GRADES_MANAGE", group.placeId);
  const assessment = await getPrisma().assessment.create({ data: { id: randomUUID(), groupId: group.id, title: body.title, assessmentType: body.assessmentType, maxScore: body.maxScore, assessmentDate: new Date(body.assessmentDate), updatedAt: new Date() } });
  await audit(auth.user.id, "ASSESSMENT_CREATED", "GROUP", group.id, group.placeId, { assessmentId: assessment.id, title: assessment.title, maxScore: assessment.maxScore });
  res.status(201).json({ data: assessment });
});

gradeRouter.get("/groups/:groupId/assessments", async (req, res) => {
  const auth = req.auth!, group = await loadGroup(req.params.groupId); assertPlaceView(auth, "GRADES_VIEW", group.placeId);
  const rows = await getPrisma().assessment.findMany({ where: { groupId: group.id }, orderBy: { assessmentDate: "desc" } }); res.json({ data: rows });
});

gradeRouter.get("/academics/groups/:groupId/matrix", async (req, res) => {
  const auth=req.auth!,group=await loadGroup(req.params.groupId);assertPlaceView(auth,"GRADES_VIEW",group.placeId);
  const prisma=getPrisma();
  const [members,assessments]=await Promise.all([
    prisma.groupMembership.findMany({where:{groupId:group.id,leftAt:null},include:{student:true},orderBy:{student:{fullName:"asc"}}}),
    prisma.assessment.findMany({where:{groupId:group.id,status:{not:"ARCHIVED"}},orderBy:[{assessmentDate:"desc"},{createdAt:"desc"}]})
  ]);
  const assessmentIds=assessments.map(row=>row.id);
  const records=assessmentIds.length?await prisma.gradeRecord.findMany({where:{assessmentId:{in:assessmentIds}}}):[];
  res.json({data:{
    group:{id:group.id,name:group.name,placeId:group.placeId},
    assessments,
    students:members.map(member=>member.student),
    records
  }});
});

gradeRouter.put("/academics/groups/:groupId/results", async (req, res) => {
  const auth=req.auth!,group=await loadGroup(req.params.groupId);assertPlaceMutation(auth,"GRADES_RECORD",group.placeId);
  const body=z.object({results:z.array(z.object({
    assessmentId:z.string().uuid(),studentId:z.string().uuid(),score:z.number(),note:z.string().trim().max(500).optional()
  })).min(1).max(2000)}).parse(req.body);
  const uniqueKeys=new Set(body.results.map(item=>`${item.assessmentId}:${item.studentId}`));
  if(uniqueKeys.size!==body.results.length)throw conflict("GRADE_DUPLICATE_CELL","لا يجوز إرسال نفس الطالب ونفس الاختبار مرتين في عملية الحفظ");
  const prisma=getPrisma(),assessmentIds=[...new Set(body.results.map(item=>item.assessmentId))],studentIds=[...new Set(body.results.map(item=>item.studentId))];
  const [assessments,memberships,students]=await Promise.all([
    prisma.assessment.findMany({where:{id:{in:assessmentIds},groupId:group.id,status:{not:"ARCHIVED"}}}),
    prisma.groupMembership.findMany({where:{groupId:group.id,studentId:{in:studentIds},leftAt:null}}),
    prisma.student.findMany({where:{id:{in:studentIds}}})
  ]);
  if(assessments.length!==assessmentIds.length)throw conflict("ASSESSMENT_NOT_IN_GROUP","أحد الاختبارات غير متاح داخل هذه المجموعة");
  if(memberships.length!==studentIds.length)throw conflict("ASSESSMENT_STUDENT_NOT_IN_GROUP","أحد الطلاب غير منضم حاليًا للمجموعة");
  if(students.length!==studentIds.length)throw notFound("STUDENT_NOT_FOUND","أحد الطلاب غير موجود");
  const assessmentMap=new Map(assessments.map(row=>[row.id,row])),studentMap=new Map(students.map(row=>[row.id,row]));
  const prepared=body.results.map(item=>{
    const assessment=assessmentMap.get(item.assessmentId)!,
      student=studentMap.get(item.studentId)!;
    assertOperationalStudent(student);
    try{assertValidScore(item.score,assessment.maxScore);}catch{throw conflict("GRADE_SCORE_INVALID",`الدرجة يجب أن تكون بين 0 و ${assessment.maxScore}`);}
    return {assessment,student,score:item.score,note:item.note??null};
  });
  const saved=await prisma.$transaction(async tx=>{
    const output:any[]=[];
    for(const item of prepared)output.push(await tx.gradeRecord.upsert({
      where:{assessmentId_studentId:{assessmentId:item.assessment.id,studentId:item.student.id}},
      create:{id:randomUUID(),assessmentId:item.assessment.id,studentId:item.student.id,score:item.score,note:item.note,updatedAt:new Date()},
      update:{score:item.score,note:item.note,version:{increment:1}}
    }));
    return output;
  });
  for(const item of prepared)await audit(auth.user.id,"GRADE_RECORDED","STUDENT",item.student.id,group.placeId,{
    assessmentId:item.assessment.id,score:item.score,maxScore:item.assessment.maxScore,batch:true
  });
  res.json({data:{saved,count:saved.length}});
});

gradeRouter.get("/academics/assessments/:id/results", async (req, res) => {
  const auth = req.auth!, assessment = await loadAssessment(req.params.id); assertPlaceView(auth, "GRADES_VIEW", assessment.group.placeId);
  const prisma = getPrisma();
  const members = await prisma.groupMembership.findMany({ where: { groupId: assessment.groupId, leftAt: null }, include: { student: true }, orderBy: { student: { fullName: "asc" } } });
  const records = await prisma.gradeRecord.findMany({ where: { assessmentId: assessment.id } }); const byStudent = new Map(records.map((x) => [x.studentId, x]));
  res.json({ data: { assessment, students: members.map((m) => ({ student: m.student, result: byStudent.get(m.studentId) ?? null })) } });
});

gradeRouter.put("/academics/assessments/:id/results", async (req, res) => {
  const auth = req.auth!, assessment = await loadAssessment(req.params.id); assertPlaceMutation(auth, "GRADES_RECORD", assessment.group.placeId);
  const body = z.object({ results: z.array(z.object({ studentId: z.string().uuid(), score: z.number(), note: z.string().trim().max(500).optional() })).min(1).max(500) }).parse(req.body);
  const prisma = getPrisma();
  const uniqueIds = new Set(body.results.map((x) => x.studentId)); if (uniqueIds.size !== body.results.length) throw conflict("GRADE_DUPLICATE_STUDENT", "لا يجوز إرسال الطالب مرتين في نفس عملية الحفظ");
  const prepared: Array<{student:any;score:number;note:string|null}> = [];
  for (const item of body.results) {
    await assertCurrentGroupStudent(assessment.groupId, item.studentId);
    const student = await prisma.student.findUnique({ where: { id: item.studentId } }); if (!student) throw notFound("STUDENT_NOT_FOUND", "الطالب غير موجود"); assertOperationalStudent(student);
    try { assertValidScore(item.score, assessment.maxScore); } catch { throw conflict("GRADE_SCORE_INVALID", `الدرجة يجب أن تكون بين 0 و ${assessment.maxScore}`); }
    prepared.push({student,score:item.score,note:item.note??null});
  }
  const output = await prisma.$transaction(async (tx) => {
    const saved:any[]=[];
    for (const item of prepared) {
      saved.push(await tx.gradeRecord.upsert({ where: { assessmentId_studentId: { assessmentId: assessment.id, studentId: item.student.id } }, create: { id: randomUUID(), assessmentId: assessment.id, studentId: item.student.id, score: item.score, note: item.note, updatedAt: new Date() }, update: { score: item.score, note: item.note, version: { increment: 1 } } }));
    }
    return saved;
  });
  for (const item of prepared) await audit(auth.user.id, "GRADE_RECORDED", "STUDENT", item.student.id, assessment.group.placeId, { assessmentId: assessment.id, score: item.score, maxScore: assessment.maxScore });
  res.json({ data: output });
});

gradeRouter.post("/academics/assessments/:id/scan", async (req, res) => {
  const auth = req.auth!, assessment = await loadAssessment(req.params.id); assertPlaceMutation(auth, "GRADES_RECORD", assessment.group.placeId);
  const body = z.object({ credential: z.string().trim().min(1).max(300) }).parse(req.body), identified = await identifyStudent(body.credential); assertOperationalStudent(identified.student); await assertCurrentGroupStudent(assessment.groupId, identified.student.id);
  const existing = await getPrisma().gradeRecord.findUnique({ where: { assessmentId_studentId: { assessmentId: assessment.id, studentId: identified.student.id } } });
  await audit(auth.user.id, "GRADE_STUDENT_IDENTIFIED", "STUDENT", identified.student.id, assessment.group.placeId, { assessmentId: assessment.id, viaCard: identified.viaCard });
  res.json({ data: { student: { id: identified.student.id, fullName: identified.student.fullName, studentCode: identified.student.studentCode }, existingResult: existing, saved: false } });
});

gradeRouter.patch("/academics/assessments/:id", async (req, res) => {
  const auth = req.auth!, assessment = await loadAssessment(req.params.id); assertPlaceMutation(auth, "GRADES_MANAGE", assessment.group.placeId);
  const body = z.object({ title: z.string().trim().min(2).max(160).optional(), maxScore: z.number().positive().max(10000).optional(), assessmentDate: z.string().datetime().optional(), status: z.enum(["ACTIVE", "ARCHIVED"]).optional(), expectedVersion: z.number().int().min(1) }).parse(req.body);
  if (assessment.version !== body.expectedVersion) throw conflict("VERSION_CONFLICT", "تم تعديل الاختبار بواسطة مستخدم آخر");
  if (body.maxScore !== undefined) { const over = await getPrisma().gradeRecord.findFirst({ where: { assessmentId: assessment.id, score: { gt: body.maxScore } } }); if (over) throw conflict("ASSESSMENT_MAX_SCORE_TOO_LOW", "توجد درجات مسجلة أعلى من الدرجة النهائية الجديدة"); }
  const updated = await getPrisma().assessment.update({ where: { id: assessment.id }, data: { ...(body.title !== undefined ? { title: body.title } : {}), ...(body.maxScore !== undefined ? { maxScore: body.maxScore } : {}), ...(body.assessmentDate !== undefined ? { assessmentDate: new Date(body.assessmentDate) } : {}), ...(body.status !== undefined ? { status: body.status } : {}), version: { increment: 1 } } });
  await audit(auth.user.id, "ASSESSMENT_UPDATED", "GROUP", assessment.groupId, assessment.group.placeId, { assessmentId: assessment.id, expectedVersion: body.expectedVersion }); res.json({ data: updated });
});
