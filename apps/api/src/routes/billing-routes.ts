import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { addDays, billingPeriodsForPlan, chargeGrossMinor, classifyStudentFinancialStatus, localDateTimeToUtc, localInfo, type BillingPlanType } from "@teacher-manager/domain";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPermission, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { getPrisma } from "../db.js";
import { conflict, notFound } from "../http-error.js";
import { billingPlanSnapshot, createCharge, cancelCharge, adjustCharge, loadPlaceFinancialDashboard, loadStudentFinanceDetail, loadStudentFinancePosition } from "../finance/finance-service.js";

export const billingRouter=Router(); billingRouter.use(requireAuth);
billingRouter.use("/billing",(_req,_res,next)=>{try{assertLicensedFeature("finance");next();}catch(e){next(e);}});

const planType=z.enum(["PER_SESSION","WEEKLY","MONTHLY","EVERY_N_MONTHS","TERM","YEARLY","ONE_TIME","CUSTOM"]);
const customEntry=z.object({key:z.string().trim().min(1).max(80),label:z.string().trim().max(160).optional(),dueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),amountMinor:z.number().int().positive().optional()});
const planSchema=z.object({code:z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/).optional(),name:z.string().trim().min(2).max(160),type:planType,amountMinor:z.number().int().positive(),currency:z.string().trim().length(3).default("EGP"),intervalMonths:z.number().int().min(1).max(24).optional(),anchorDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),firstDueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),monthlyDueDay:z.number().int().min(1).max(31).optional(),gracePeriodDays:z.number().int().min(0).max(365).default(0),termStart:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),termEnd:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),yearlyRenewalMonth:z.number().int().min(1).max(12).optional(),yearlyRenewalDay:z.number().int().min(1).max(31).optional(),customSchedule:z.array(customEntry).max(100).default([]),chargeOnPresence:z.boolean().default(true),chargeExceptionalAttendance:z.boolean().default(false)});
const d=(value?:string|Date|null)=>value?(value instanceof Date?value:new Date(`${value}T00:00:00.000Z`)):null;
const dateOnly=(value:Date)=>value.toISOString().slice(0,10);
function mapPlanBody(body:any){return {code:(body.code??`PLAN-${randomUUID().slice(0,8)}`).toUpperCase(),name:body.name,type:body.type,amountMinor:body.amountMinor,currency:body.currency.toUpperCase(),intervalMonths:body.intervalMonths??null,anchorDate:d(body.anchorDate),firstDueDate:d(body.firstDueDate),monthlyDueDay:body.monthlyDueDay??null,gracePeriodDays:body.gracePeriodDays,termStart:d(body.termStart),termEnd:d(body.termEnd),yearlyRenewalMonth:body.yearlyRenewalMonth??null,yearlyRenewalDay:body.yearlyRenewalDay??null,customScheduleJson:JSON.stringify(body.customSchedule??[]),chargeOnPresence:body.chargeOnPresence,chargeExceptionalAttendance:body.chargeExceptionalAttendance,updatedAt:new Date()};}

const feeDateSchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const previousDate=(key:string)=>addDays(d(key)!, -1);
const dateMax=(...keys:string[])=>[...keys].sort().at(-1)!;
const dateMin=(...keys:string[])=>[...keys].sort().at(0)!;
const activeAt=(row:any,key:string)=>dateOnly(new Date(row.effectiveFrom))<=key&&(!row.effectiveTo||dateOnly(new Date(row.effectiveTo))>=key);
const parsePlanSnapshot=(row:any)=>JSON.parse(String(row.planSnapshotJson??"{}"));
const overrideAt=(rows:any[],studentId:string,key:string)=>rows.filter(row=>row.studentId===studentId&&activeAt(row,key)).sort((a,b)=>String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)))[0]??null;

const currentCyclePeriod=(plan:any,startKey:string,today:string)=>{
  if(!plan||plan.type==="PER_SESSION")return null;
  const configuredDates=[plan.anchorDate,plan.firstDueDate,plan.termEnd,...(plan.customSchedule??[]).map((row:any)=>row.dueDate)].filter(Boolean).map((value:any)=>String(value).slice(0,10));
  const searchEnd=[dateOnly(addDays(d(today)!,4000)),...configuredDates].sort().at(-1)!;
  const periods=billingPeriodsForPlan({...plan,type:plan.type as BillingPlanType,customSchedule:plan.customSchedule??[]},startKey,startKey,null,searchEnd);
  return periods.find((period:any)=>period.startDate<=today&&period.endDate>=today)??periods.find((period:any)=>period.dueDate>=today)??periods.at(-1)??null;
};

async function loadBillingGroup(groupId:string){
  const group=await getPrisma().studyGroup.findUnique({where:{id:groupId},select:{id:true,name:true,placeId:true,status:true}});
  if(!group)throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة");
  return group;
}


billingRouter.post("/billing/plans",async(req,res)=>{const auth=req.auth!;assertPermission(auth,"BILLING_MANAGE");const body=planSchema.parse(req.body),prisma=getPrisma();try{const plan=await prisma.billingPlan.create({data:{id:randomUUID(),...mapPlanBody(body)}});await audit(auth.user.id,"BILLING_PLAN_CREATED","BILLING_PLAN",plan.id,null,{code:plan.code,type:plan.type,amountMinor:plan.amountMinor});res.status(201).json({data:plan});}catch(e:any){if(String(e?.message).toLowerCase().includes("unique"))throw conflict("BILLING_PLAN_CODE_EXISTS","ظƒظˆط¯ ط§ظ„ط®ط·ط© ظ…ط³طھط®ط¯ظ… ط¨ط§ظ„ظپط¹ظ„");throw e;}});




billingRouter.put("/billing/groups/:groupId/default-plan",async(req,res)=>{
  const auth=req.auth!,body=z.object({planId:z.string().uuid(),effectiveFrom:feeDateSchema,expectedVersion:z.number().int().min(1).optional()}).parse(req.body),prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);
  assertPlaceMutation(auth,"BILLING_MANAGE",group.placeId);
  const plan=await prisma.billingPlan.findUnique({where:{id:body.planId}});if(!plan||plan.status!=="ACTIVE")throw conflict("BILLING_PLAN_INACTIVE","خطة الرسوم غير موجودة أو غير نشطة");
  const memberIds=(await prisma.groupMembership.findMany({where:{groupId:group.id,leftAt:null},select:{studentId:true}})).map(x=>x.studentId);
  if(memberIds.length){const overlap=await prisma.studentBillingEnrollment.findFirst({where:{studentId:{in:memberIds},planId:plan.id,state:{in:["ACTIVE","PAUSED"]}}});if(overlap)throw conflict("GROUP_PLAN_LEGACY_ENROLLMENT_CONFLICT","يوجد طالب في المجموعة مشترك بالفعل في نفس الخطة من المالية العامة. أنهِ الاشتراك القديم أو اختر خطة أخرى حتى لا يتكرر الاستحقاق.");}
  const current=await prisma.groupBillingPolicy.findFirst({where:{groupId:group.id,effectiveTo:null},orderBy:{effectiveFrom:"desc"}});
  if(body.expectedVersion!==undefined&&current&&current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل رسوم المجموعة من مكان آخر. حدّث البيانات وحاول مرة أخرى.");
  const start=d(body.effectiveFrom)!;
  let row:any;
  if(current&&body.effectiveFrom<dateOnly(current.effectiveFrom))throw conflict("GROUP_FEE_EFFECTIVE_DATE_INVALID","تاريخ تطبيق الرسوم الجديدة يجب ألا يسبق بداية الرسوم الحالية.");
  if(current&&body.effectiveFrom===dateOnly(current.effectiveFrom)){
    const used=await prisma.billingCharge.count({where:{groupBillingPolicyId:current.id}});
    if(used>0)throw conflict("GROUP_FEE_HISTORY_LOCKED","تم إنشاء استحقاقات بهذه الرسوم بالفعل. اختر تاريخًا جديدًا حتى يظل التاريخ القديم محفوظًا.");
    row=await prisma.groupBillingPolicy.update({where:{id:current.id},data:{planId:plan.id,planSnapshotJson:JSON.stringify(billingPlanSnapshot(plan)),createdByUserId:auth.user.id,version:{increment:1}}});
  }else{
    if(current)await prisma.groupBillingPolicy.update({where:{id:current.id},data:{effectiveTo:previousDate(body.effectiveFrom),version:{increment:1}}});
    row=await prisma.groupBillingPolicy.create({data:{id:randomUUID(),groupId:group.id,planId:plan.id,planSnapshotJson:JSON.stringify(billingPlanSnapshot(plan)),effectiveFrom:start,createdByUserId:auth.user.id,updatedAt:new Date()}});
  }
  await audit(auth.user.id,"GROUP_BILLING_POLICY_SET","GROUP",group.id,group.placeId,{planId:plan.id,effectiveFrom:body.effectiveFrom});
  res.json({data:{...row,planSnapshot:parsePlanSnapshot(row)}});
});


billingRouter.put("/billing/groups/:groupId/default-plan/configure",async(req,res)=>{
  const auth=req.auth!,body=z.object({plan:planSchema,effectiveFrom:feeDateSchema,expectedVersion:z.number().int().min(1).optional()}).parse(req.body),prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);
  assertPlaceMutation(auth,"BILLING_MANAGE",group.placeId);
  const result=await prisma.$transaction(async(tx:any)=>{
    const current=await tx.groupBillingPolicy.findFirst({where:{groupId:group.id,effectiveTo:null},orderBy:{effectiveFrom:"desc"}});
    if(body.expectedVersion!==undefined&&current&&current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل رسوم المجموعة من مكان آخر. حدّث البيانات وحاول مرة أخرى.");
    if(current&&body.effectiveFrom<dateOnly(current.effectiveFrom))throw conflict("GROUP_FEE_EFFECTIVE_DATE_INVALID","تاريخ تطبيق الرسوم الجديدة يجب ألا يسبق بداية الرسوم الحالية.");
    if(current&&body.effectiveFrom===dateOnly(current.effectiveFrom)){
      const used=await tx.billingCharge.count({where:{groupBillingPolicyId:current.id}});
      if(used>0)throw conflict("GROUP_FEE_HISTORY_LOCKED","تم إنشاء استحقاقات بهذه الرسوم بالفعل. اختر تاريخًا جديدًا حتى يظل التاريخ القديم محفوظًا.");
    }
    const plan=await tx.billingPlan.create({data:{id:randomUUID(),...mapPlanBody(body.plan)}}),start=d(body.effectiveFrom)!;
    let row:any;
    if(current&&body.effectiveFrom===dateOnly(current.effectiveFrom)){
      row=await tx.groupBillingPolicy.update({where:{id:current.id},data:{planId:plan.id,planSnapshotJson:JSON.stringify(billingPlanSnapshot(plan)),createdByUserId:auth.user.id,version:{increment:1}}});
    }else{
      if(current)await tx.groupBillingPolicy.update({where:{id:current.id},data:{effectiveTo:previousDate(body.effectiveFrom),version:{increment:1}}});
      row=await tx.groupBillingPolicy.create({data:{id:randomUUID(),groupId:group.id,planId:plan.id,planSnapshotJson:JSON.stringify(billingPlanSnapshot(plan)),effectiveFrom:start,createdByUserId:auth.user.id,updatedAt:new Date()}});
    }
    return {row,plan};
  });
  await audit(auth.user.id,"BILLING_PLAN_CREATED","BILLING_PLAN",result.plan.id,null,{code:result.plan.code,type:result.plan.type,amountMinor:result.plan.amountMinor,source:"GROUP_DEFAULT_ATOMIC"});
  await audit(auth.user.id,"GROUP_BILLING_POLICY_SET","GROUP",group.id,group.placeId,{planId:result.plan.id,effectiveFrom:body.effectiveFrom,atomic:true});
  res.json({data:{...result.row,plan:billingPlanSnapshot(result.plan),planSnapshot:parsePlanSnapshot(result.row)}});
});

billingRouter.post("/billing/groups/:groupId/default-plan/clear",async(req,res)=>{
  const auth=req.auth!,body=z.object({effectiveFrom:feeDateSchema,expectedVersion:z.number().int().min(1).optional()}).parse(req.body),prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);
  assertPlaceMutation(auth,"BILLING_MANAGE",group.placeId);
  const current=await prisma.groupBillingPolicy.findFirst({where:{groupId:group.id,effectiveTo:null},orderBy:{effectiveFrom:"desc"}});
  if(!current)return res.json({data:{cleared:false,duplicate:true}});
  if(body.expectedVersion!==undefined&&current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل رسوم المجموعة من مكان آخر. حدّث البيانات وحاول مرة أخرى.");
  const currentStart=dateOnly(current.effectiveFrom);if(body.effectiveFrom<currentStart)throw conflict("GROUP_FEE_EFFECTIVE_DATE_INVALID","تاريخ الإيقاف يجب ألا يسبق بداية الرسوم الحالية.");
  const used=await prisma.billingCharge.count({where:{groupBillingPolicyId:current.id}});
  if(body.effectiveFrom===currentStart&&used===0)await prisma.groupBillingPolicy.delete({where:{id:current.id}});
  else if(body.effectiveFrom===currentStart)throw conflict("GROUP_FEE_HISTORY_LOCKED","تم إنشاء استحقاقات بهذه الرسوم بالفعل. اختر تاريخ إيقاف لاحقًا حتى يظل التاريخ محفوظًا.");
  else await prisma.groupBillingPolicy.update({where:{id:current.id},data:{effectiveTo:previousDate(body.effectiveFrom),version:{increment:1}}});
  await audit(auth.user.id,"GROUP_BILLING_POLICY_CLEARED","GROUP",group.id,group.placeId,{effectiveFrom:body.effectiveFrom});
  res.json({data:{cleared:true}});
});

async function requireOpenFinanceShift(auth:any,placeId:string){
  const shift=await getPrisma().workShift.findFirst({where:{userId:auth.user.id,placeId,status:"OPEN"},orderBy:{openedAt:"desc"}});
  if(!shift)throw conflict("OPEN_SHIFT_REQUIRED","يجب فتح شيفت في المكان الحالي قبل تنفيذ الإجراء المالي");
  return shift;
}

billingRouter.put("/billing/groups/:groupId/students/:studentId/fee-override",async(req,res)=>{
  const auth=req.auth!,body=z.object({amountMinor:z.number().int().positive(),effectiveFrom:feeDateSchema,reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1).optional()}).parse(req.body),prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);
  assertPlaceMutation(auth,"BILLING_SPECIAL_PRICE",group.placeId);
  const membership=await prisma.groupMembership.findFirst({where:{groupId:group.id,studentId:req.params.studentId,leftAt:null}});if(!membership)throw notFound("MEMBERSHIP_NOT_FOUND","الطالب غير منضم حاليًا للمجموعة");
  const current=await prisma.groupStudentFeeOverride.findFirst({where:{groupId:group.id,studentId:req.params.studentId,effectiveTo:null},orderBy:{effectiveFrom:"desc"}});
  if(body.expectedVersion!==undefined&&current&&current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل رسوم الطالب من مكان آخر. حدّث البيانات وحاول مرة أخرى.");
  if(current&&body.effectiveFrom<dateOnly(current.effectiveFrom))throw conflict("GROUP_FEE_EFFECTIVE_DATE_INVALID","تاريخ تطبيق الرسوم الخاصة يجب ألا يسبق بداية التعديل الحالي.");
  const shift=await requireOpenFinanceShift(auth,group.placeId),beforeAmountMinor=current?.amountMinor??null,beforeKind=current?.kind??null,start=d(body.effectiveFrom)!,sameStart=Boolean(current&&body.effectiveFrom===dateOnly(current.effectiveFrom));
  if(current&&sameStart){const used=await prisma.billingCharge.count({where:{groupFeeOverrideId:current.id}});if(used>0)throw conflict("GROUP_FEE_HISTORY_LOCKED","تم إنشاء استحقاقات بهذا السعر بالفعل. اختر تاريخًا جديدًا حتى يظل التاريخ القديم محفوظًا.");}
  const row=await prisma.$transaction(async(tx:any)=>{
    if(current&&sameStart){const updated=await tx.groupStudentFeeOverride.update({where:{id:current.id},data:{amountMinor:body.amountMinor,kind:"SPECIAL_PRICE",reason:body.reason,createdByUserId:auth.user.id,createdShiftId:shift.id,endedReason:null,endedByUserId:null,endedShiftId:null,effectiveTo:null,version:{increment:1},updatedAt:new Date()}});await tx.financeActionEvent.create({data:{id:randomUUID(),studentId:req.params.studentId,groupId:group.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,actionType:"SPECIAL_PRICE_SET",beforeKind,beforeAmountMinor,afterKind:"SPECIAL_PRICE",afterAmountMinor:body.amountMinor,reason:body.reason,effectiveFrom:start,referenceId:updated.id}});return updated;}
    if(current)await tx.groupStudentFeeOverride.update({where:{id:current.id},data:{effectiveTo:previousDate(body.effectiveFrom),endedReason:body.reason,endedByUserId:auth.user.id,endedShiftId:shift.id,version:{increment:1}}});
    const created=await tx.groupStudentFeeOverride.create({data:{id:randomUUID(),groupId:group.id,studentId:req.params.studentId,amountMinor:body.amountMinor,kind:"SPECIAL_PRICE",effectiveFrom:start,reason:body.reason,createdByUserId:auth.user.id,createdShiftId:shift.id,updatedAt:new Date()}});
    await tx.financeActionEvent.create({data:{id:randomUUID(),studentId:req.params.studentId,groupId:group.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,actionType:"SPECIAL_PRICE_SET",beforeKind,beforeAmountMinor,afterKind:"SPECIAL_PRICE",afterAmountMinor:body.amountMinor,reason:body.reason,effectiveFrom:start,referenceId:created.id}});return created;
  });
  await audit(auth.user.id,"GROUP_STUDENT_FEE_OVERRIDE_SET","STUDENT",req.params.studentId,group.placeId,{groupId:group.id,kind:"SPECIAL_PRICE",amountMinor:body.amountMinor,effectiveFrom:body.effectiveFrom,reason:body.reason,shiftId:shift.id});res.json({data:row});
});

billingRouter.put("/billing/groups/:groupId/students/:studentId/fee-exemption",async(req,res)=>{
  const auth=req.auth!,body=z.object({effectiveFrom:feeDateSchema,reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1).optional()}).parse(req.body),prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);
  assertPlaceMutation(auth,"BILLING_EXEMPT",group.placeId);
  const membership=await prisma.groupMembership.findFirst({where:{groupId:group.id,studentId:req.params.studentId,leftAt:null}});if(!membership)throw notFound("MEMBERSHIP_NOT_FOUND","الطالب غير منضم حاليًا للمجموعة");
  const current=await prisma.groupStudentFeeOverride.findFirst({where:{groupId:group.id,studentId:req.params.studentId,effectiveTo:null},orderBy:{effectiveFrom:"desc"}});
  if(body.expectedVersion!==undefined&&current&&current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل رسوم الطالب من مكان آخر. حدّث البيانات وحاول مرة أخرى.");
  if(current&&body.effectiveFrom<dateOnly(current.effectiveFrom))throw conflict("GROUP_FEE_EFFECTIVE_DATE_INVALID","تاريخ تطبيق الإعفاء يجب ألا يسبق بداية التعديل الحالي.");
  const shift=await requireOpenFinanceShift(auth,group.placeId),beforeAmountMinor=current?.amountMinor??null,beforeKind=current?.kind??null,start=d(body.effectiveFrom)!,sameStart=Boolean(current&&body.effectiveFrom===dateOnly(current.effectiveFrom));
  if(current&&sameStart){const used=await prisma.billingCharge.count({where:{groupFeeOverrideId:current.id}});if(used>0)throw conflict("GROUP_FEE_HISTORY_LOCKED","تم إنشاء استحقاقات بهذا السعر بالفعل. اختر تاريخًا جديدًا حتى يظل التاريخ القديم محفوظًا.");}
  const row=await prisma.$transaction(async(tx:any)=>{
    if(current&&sameStart){const updated=await tx.groupStudentFeeOverride.update({where:{id:current.id},data:{amountMinor:0,kind:"EXEMPT",reason:body.reason,createdByUserId:auth.user.id,createdShiftId:shift.id,endedReason:null,endedByUserId:null,endedShiftId:null,effectiveTo:null,version:{increment:1},updatedAt:new Date()}});await tx.financeActionEvent.create({data:{id:randomUUID(),studentId:req.params.studentId,groupId:group.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,actionType:"EXEMPTION_SET",beforeKind,beforeAmountMinor,afterKind:"EXEMPT",afterAmountMinor:0,reason:body.reason,effectiveFrom:start,referenceId:updated.id}});return updated;}
    if(current)await tx.groupStudentFeeOverride.update({where:{id:current.id},data:{effectiveTo:previousDate(body.effectiveFrom),endedReason:body.reason,endedByUserId:auth.user.id,endedShiftId:shift.id,version:{increment:1}}});
    const created=await tx.groupStudentFeeOverride.create({data:{id:randomUUID(),groupId:group.id,studentId:req.params.studentId,amountMinor:0,kind:"EXEMPT",effectiveFrom:start,reason:body.reason,createdByUserId:auth.user.id,createdShiftId:shift.id,updatedAt:new Date()}});
    await tx.financeActionEvent.create({data:{id:randomUUID(),studentId:req.params.studentId,groupId:group.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,actionType:"EXEMPTION_SET",beforeKind,beforeAmountMinor,afterKind:"EXEMPT",afterAmountMinor:0,reason:body.reason,effectiveFrom:start,referenceId:created.id}});return created;
  });
  await audit(auth.user.id,"GROUP_STUDENT_FEE_EXEMPTION_SET","STUDENT",req.params.studentId,group.placeId,{groupId:group.id,kind:"EXEMPT",effectiveFrom:body.effectiveFrom,reason:body.reason,shiftId:shift.id});res.json({data:row});
});

billingRouter.post("/billing/groups/:groupId/students/:studentId/fee-override/clear",async(req,res)=>{
  const auth=req.auth!,body=z.object({effectiveFrom:feeDateSchema,reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1).optional()}).parse(req.body),prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);
  const current=await prisma.groupStudentFeeOverride.findFirst({where:{groupId:group.id,studentId:req.params.studentId,effectiveTo:null},orderBy:{effectiveFrom:"desc"}});if(!current)return res.json({data:{cleared:false,duplicate:true}});
  const permission=current.kind==="EXEMPT"?"BILLING_EXEMPT":"BILLING_SPECIAL_PRICE";assertPlaceMutation(auth,permission,group.placeId);
  if(body.expectedVersion!==undefined&&current.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","تم تعديل رسوم الطالب من مكان آخر. حدّث البيانات وحاول مرة أخرى.");
  const currentStart=dateOnly(current.effectiveFrom);if(body.effectiveFrom<currentStart)throw conflict("GROUP_FEE_EFFECTIVE_DATE_INVALID","تاريخ الرجوع للرسوم الافتراضية يجب ألا يسبق بداية التعديل الحالي.");
  const shift=await requireOpenFinanceShift(auth,group.placeId),sameStart=body.effectiveFrom===currentStart;if(sameStart){const used=await prisma.billingCharge.count({where:{groupFeeOverrideId:current.id}});if(used>0)throw conflict("GROUP_FEE_HISTORY_LOCKED","تم إنشاء استحقاقات بهذا السعر بالفعل. اختر تاريخًا لاحقًا حتى يظل التاريخ القديم محفوظًا.");}
  await prisma.$transaction(async(tx:any)=>{if(sameStart)await tx.groupStudentFeeOverride.delete({where:{id:current.id}});else await tx.groupStudentFeeOverride.update({where:{id:current.id},data:{effectiveTo:previousDate(body.effectiveFrom),endedReason:body.reason,endedByUserId:auth.user.id,endedShiftId:shift.id,version:{increment:1}}});await tx.financeActionEvent.create({data:{id:randomUUID(),studentId:req.params.studentId,groupId:group.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,actionType:"RETURN_TO_GROUP_DEFAULT",beforeKind:current.kind,beforeAmountMinor:current.amountMinor,afterKind:null,afterAmountMinor:null,reason:body.reason,effectiveFrom:d(body.effectiveFrom)!,referenceId:current.id}});});
  await audit(auth.user.id,"GROUP_STUDENT_FEE_OVERRIDE_CLEARED","STUDENT",req.params.studentId,group.placeId,{groupId:group.id,kind:current.kind,effectiveFrom:body.effectiveFrom,reason:body.reason,shiftId:shift.id});res.json({data:{cleared:true}});
});

billingRouter.get("/billing/groups/:groupId/snapshot",async(req,res)=>{
  const auth=req.auth!,prisma=getPrisma(),group=await loadBillingGroup(req.params.groupId);assertPlaceView(auth,"BILLING_VIEW",group.placeId);
  const q=z.object({asOf:feeDateSchema.optional()}).parse(req.query),today=q.asOf??localInfo(new Date()).dateKey,todayDate=d(today)!;
  const [members,currentPolicy,scheduledPolicy,overrides,memberPeriods]=await Promise.all([
    prisma.groupMembership.findMany({where:{groupId:group.id,leftAt:null},include:{student:true},orderBy:{student:{fullName:"asc"}}}),
    prisma.groupBillingPolicy.findFirst({where:{groupId:group.id,effectiveFrom:{lte:todayDate},OR:[{effectiveTo:null},{effectiveTo:{gte:todayDate}}]},orderBy:{effectiveFrom:"desc"}}),
    prisma.groupBillingPolicy.findFirst({where:{groupId:group.id,effectiveFrom:{gt:todayDate}},orderBy:{effectiveFrom:"asc"}}),
    prisma.groupStudentFeeOverride.findMany({where:{groupId:group.id},orderBy:{effectiveFrom:"desc"}}),
    prisma.groupMembershipPeriod.findMany({where:{groupId:group.id,leftAt:null},orderBy:{enrolledAt:"desc"}})
  ]);
  const ids=members.map(x=>x.studentId),charges=ids.length?await prisma.billingCharge.findMany({where:{groupId:group.id,studentId:{in:ids}},include:{adjustments:true,allocations:{include:{payment:true}}},orderBy:[{dueDate:"asc"},{createdAt:"asc"}]}):[];
  const policySnapshot=currentPolicy?parsePlanSnapshot(currentPolicy):null,scheduledPolicySnapshot=scheduledPolicy?parsePlanSnapshot(scheduledPolicy):null;
  const legacy=currentPolicy&&ids.length?await prisma.studentBillingEnrollment.findMany({where:{studentId:{in:ids},planId:currentPolicy.planId,state:{in:["ACTIVE","PAUSED"]}},select:{studentId:true}}):[];
  const legacyIds=new Set(legacy.map(x=>x.studentId));
  const rows=members.map(member=>{
    const studentCharges=charges.filter(c=>c.studentId===member.studentId),override=overrideAt(overrides,member.studentId,today);
    let requiredMinor=0,paidMinor=0,remainingMinor=0,overdueMinor=0;
    const paymentTotals=new Map<string,{amountMinor:number;occurredAt:Date}>();
    for(const charge of studentCharges){
      if(charge.status==="CANCELLED")continue;
      const adjustmentMinor=charge.adjustments.reduce((sum:number,row:any)=>sum+row.amountMinor,0),gross=chargeGrossMinor({amountMinor:charge.amountMinor,adjustmentMinor});
      const allocations=charge.allocations.filter((row:any)=>row.status==="ACTIVE"&&row.payment.status==="POSTED"),allocated=allocations.reduce((sum:number,row:any)=>sum+row.amountMinor,0),remaining=Math.max(0,gross-allocated);
      requiredMinor+=gross;paidMinor+=Math.min(gross,allocated);remainingMinor+=remaining;if(remaining>0&&dateOnly(charge.graceDeadline)<today)overdueMinor+=remaining;
      for(const allocation of allocations){const key=allocation.paymentId,current=paymentTotals.get(key)??{amountMinor:0,occurredAt:allocation.payment.occurredAt};current.amountMinor+=allocation.amountMinor;paymentTotals.set(key,current);}
    }
    const latestPayment=[...paymentTotals.values()].sort((a,b)=>b.occurredAt.getTime()-a.occurredAt.getTime())[0]??null;
    const classified=classifyStudentFinancialStatus({grossMinor:requiredMinor,allocatedMinor:paidMinor,outstandingMinor:remainingMinor,arrearsMinor:overdueMinor});
    const feeSource=override?.kind==="EXEMPT"?"EXEMPT":override?"SPECIAL_PRICE":policySnapshot?"GROUP_DEFAULT":"NONE";
    const status=feeSource==="NONE"?"NO_FEE":feeSource==="EXEMPT"?"EXEMPT":classified??"NOT_DUE";
    const cyclePolicy=currentPolicy??scheduledPolicy,cyclePlan=currentPolicy?policySnapshot:scheduledPolicySnapshot;
    const membershipPeriod=memberPeriods.find((period:any)=>period.studentId===member.studentId)??null;
    const cycleStart=cyclePolicy?dateMax(dateOnly(cyclePolicy.effectiveFrom),membershipPeriod?dateOnly(membershipPeriod.enrolledAt):dateOnly(cyclePolicy.effectiveFrom)):today;
    const cyclePeriod=cyclePolicy&&cyclePlan?currentCyclePeriod(cyclePlan,cycleStart,today):null;
    let currentCycle:any=null;
    if(cyclePeriod&&cyclePolicy&&cyclePlan){
      const cycleOverride=overrideAt(overrides,member.studentId,cyclePeriod.dueDate);
      if(cycleOverride?.kind==="EXEMPT"){
        currentCycle={periodKey:cyclePeriod.key,periodLabel:cyclePeriod.label,startDate:cyclePeriod.startDate,endDate:cyclePeriod.endDate,dueDate:cyclePeriod.dueDate,requiredMinor:0,paidMinor:0,remainingMinor:0,overdueMinor:0,status:"EXEMPT"};
      }else{
        const legacyCycleKey=(cyclePlan.type==="MONTHLY"||cyclePlan.type==="EVERY_N_MONTHS")?cyclePeriod.key.split(":").at(-1):null,cycleCharges=studentCharges.filter((charge:any)=>charge.groupBillingPolicyId===cyclePolicy.id&&(charge.periodKey===cyclePeriod.key||(legacyCycleKey&&charge.periodKey===legacyCycleKey))),activeCycleCharges=cycleCharges.filter((charge:any)=>charge.status!=="CANCELLED");
        let cycleRequiredMinor=0,cyclePaidMinor=0,cycleRemainingMinor=0,cycleOverdueMinor=0;
        for(const charge of activeCycleCharges){const adjustmentMinor=charge.adjustments.reduce((sum:number,row:any)=>sum+row.amountMinor,0),gross=chargeGrossMinor({amountMinor:charge.amountMinor,adjustmentMinor});const allocated=charge.allocations.filter((row:any)=>row.status==="ACTIVE"&&row.payment.status==="POSTED").reduce((sum:number,row:any)=>sum+row.amountMinor,0),remaining=Math.max(0,gross-allocated);cycleRequiredMinor+=gross;cyclePaidMinor+=Math.min(gross,allocated);cycleRemainingMinor+=remaining;if(remaining>0&&dateOnly(charge.graceDeadline)<today)cycleOverdueMinor+=remaining;}
        if(cycleCharges.length===0){cycleRequiredMinor=Number(cycleOverride?.amountMinor??cyclePeriod.amountMinor??cyclePlan.amountMinor??0);cycleRemainingMinor=cycleRequiredMinor;const graceDeadline=dateOnly(addDays(d(cyclePeriod.dueDate)!,Number(cyclePlan.gracePeriodDays??0)));if(cycleRemainingMinor>0&&graceDeadline<today)cycleOverdueMinor=cycleRemainingMinor;}
        const cycleStatus=cyclePeriod.dueDate>today||cycleRequiredMinor<=0?"NOT_DUE":cycleRemainingMinor<=0?"PAID":cyclePaidMinor>0?"PARTIALLY_PAID":"UNPAID";
        currentCycle={periodKey:cyclePeriod.key,periodLabel:cyclePeriod.label,startDate:cyclePeriod.startDate,endDate:cyclePeriod.endDate,dueDate:cyclePeriod.dueDate,requiredMinor:cycleRequiredMinor,paidMinor:cyclePaidMinor,remainingMinor:cycleRemainingMinor,overdueMinor:cycleOverdueMinor,status:cycleStatus};
      }
    }
    const currentStatus=currentCycle?.status??(override?.kind==="EXEMPT"?"EXEMPT":cyclePolicy?"NOT_DUE":"NO_FEE");
    return {student:{id:member.student.id,fullName:member.student.fullName,studentCode:member.student.studentCode},currentFeeMinor:override?.kind==="EXEMPT"?0:override?.amountMinor??policySnapshot?.amountMinor??null,feeSource,override:override?{id:override.id,kind:override.kind,amountMinor:override.amountMinor,reason:override.reason,effectiveFrom:dateOnly(override.effectiveFrom),version:override.version}:null,requiredMinor,paidMinor,remainingMinor,overdueMinor,latestPayment:latestPayment?{amountMinor:latestPayment.amountMinor,occurredAt:latestPayment.occurredAt}:null,status,currentCycle,currentStatus,legacyPlanOverlap:legacyIds.has(member.studentId)};
  });
  const statusKeys=["PAID","PARTIALLY_PAID","UNPAID","OVERDUE","NOT_DUE","NO_FEE","EXEMPT"];
  const summary=Object.fromEntries(statusKeys.map(status=>[status,rows.filter(row=>row.status===status).length]));
  const currentStatusKeys=["PAID","PARTIALLY_PAID","UNPAID","NOT_DUE","NO_FEE","EXEMPT"];
  const currentSummary=Object.fromEntries(currentStatusKeys.map(status=>[status,rows.filter(row=>row.currentStatus===status).length]));
  res.json({data:{group,asOf:today,currentPolicy:currentPolicy?{id:currentPolicy.id,planId:currentPolicy.planId,effectiveFrom:dateOnly(currentPolicy.effectiveFrom),effectiveTo:currentPolicy.effectiveTo?dateOnly(currentPolicy.effectiveTo):null,version:currentPolicy.version,plan:policySnapshot}:null,scheduledPolicy:scheduledPolicy?{id:scheduledPolicy.id,planId:scheduledPolicy.planId,effectiveFrom:dateOnly(scheduledPolicy.effectiveFrom),effectiveTo:scheduledPolicy.effectiveTo?dateOnly(scheduledPolicy.effectiveTo):null,version:scheduledPolicy.version,plan:scheduledPolicySnapshot}:null,rows,summary,currentSummary}});
});

billingRouter.get("/billing/dashboard-snapshot",async(req,res)=>{
  const auth=req.auth!;
  assertPermission(auth,"BILLING_VIEW");
  const q=z.object({
    placeId:z.string().uuid(),
    status:z.enum(["PAID","PARTIALLY_PAID","UNPAID","OVERDUE"]).optional(),
    previewLimit:z.coerce.number().int().min(1).max(10).default(4),
    limit:z.coerce.number().int().min(1).max(100).default(25),
    offset:z.coerce.number().int().min(0).default(0)
  }).parse(req.query);
  assertPlaceView(auth,"BILLING_VIEW",q.placeId);
  const data=await loadPlaceFinancialDashboard(q.placeId,{previewLimit:q.previewLimit,...(q.status!==undefined?{status:q.status}:{}),limit:q.limit,offset:q.offset});
  res.json({data});
});

billingRouter.get("/billing/plans",async(req,res)=>{const auth=req.auth!;assertPermission(auth,"BILLING_VIEW");const rows=await getPrisma().billingPlan.findMany({orderBy:[{status:"asc"},{name:"asc"}]});res.json({data:rows.map((x:any)=>({...x,customSchedule:JSON.parse(x.customScheduleJson??"[]")}))});});

billingRouter.patch("/billing/plans/:id",async(req,res)=>{const auth=req.auth!;assertPermission(auth,"BILLING_MANAGE");const body=planSchema.partial().extend({expectedVersion:z.number().int().min(1)}).parse(req.body),prisma=getPrisma(),plan=await prisma.billingPlan.findUnique({where:{id:req.params.id}});if(!plan)throw notFound("BILLING_PLAN_NOT_FOUND","ط®ط·ط© ط§ظ„ط±ط³ظˆظ… ط؛ظٹط± ظ…ظˆط¬ظˆط¯ط©");if(plan.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","طھظ… طھط¹ط¯ظٹظ„ ط®ط·ط© ط§ظ„ط±ط³ظˆظ… ط¨ظˆط§ط³ط·ط© ظ…ط³طھط®ط¯ظ… ط¢ط®ط±");const merged:any={...plan,...body,customSchedule:body.customSchedule??JSON.parse(plan.customScheduleJson??"[]")};const mapped=mapPlanBody(merged);delete (mapped as any).code;if(body.code!==undefined)(mapped as any).code=body.code.toUpperCase();const updated=await prisma.billingPlan.update({where:{id:plan.id},data:{...mapped,version:{increment:1}}});await audit(auth.user.id,"BILLING_PLAN_UPDATED","BILLING_PLAN",plan.id,null,{expectedVersion:body.expectedVersion});res.json({data:updated});});

billingRouter.post("/billing/plans/:id/deactivate",async(req,res)=>{const auth=req.auth!;assertPermission(auth,"BILLING_MANAGE");const body=z.object({reason:z.string().trim().min(3).max(500)}).parse(req.body),prisma=getPrisma(),plan=await prisma.billingPlan.findUnique({where:{id:req.params.id}});if(!plan)throw notFound("BILLING_PLAN_NOT_FOUND","ط®ط·ط© ط§ظ„ط±ط³ظˆظ… ط؛ظٹط± ظ…ظˆط¬ظˆط¯ط©");const updated=await prisma.billingPlan.update({where:{id:plan.id},data:{status:"INACTIVE",version:{increment:1}}});await audit(auth.user.id,"BILLING_PLAN_DEACTIVATED","BILLING_PLAN",plan.id,null,{reason:body.reason});res.json({data:updated});});

billingRouter.post("/billing/students/:studentId/enroll",async(req,res)=>{const auth=req.auth!,body=z.object({planId:z.string().uuid(),startDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),allowHistoricalBackfill:z.boolean().default(false)}).parse(req.body),prisma=getPrisma();const student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student)throw notFound("STUDENT_NOT_FOUND","ط§ظ„ط·ط§ظ„ط¨ ط؛ظٹط± ظ…ظˆط¬ظˆط¯");assertPlaceMutation(auth,"BILLING_MANAGE",student.placeId);const plan=await prisma.billingPlan.findUnique({where:{id:body.planId}});if(!plan||plan.status!=="ACTIVE")throw conflict("BILLING_PLAN_INACTIVE","ط®ط·ط© ط§ظ„ط±ط³ظˆظ… ط؛ظٹط± ظ†ط´ط·ط©");const live=await prisma.studentBillingEnrollment.findFirst({where:{studentId:student.id,planId:plan.id,state:{in:["ACTIVE","PAUSED"]}}});if(live)throw conflict("BILLING_ENROLLMENT_EXISTS","ط§ظ„ط·ط§ظ„ط¨ ظ…ط´طھط±ظƒ ط¨ط§ظ„ظپط¹ظ„ ظپظٹ ط§ظ„ط®ط·ط©");const groupIds=(await prisma.groupMembership.findMany({where:{studentId:student.id,leftAt:null},select:{groupId:true}})).map(x=>x.groupId);if(groupIds.length){const today=d(localInfo(new Date()).dateKey)!;const groupPolicy=await prisma.groupBillingPolicy.findFirst({where:{groupId:{in:groupIds},planId:plan.id,effectiveFrom:{lte:today},OR:[{effectiveTo:null},{effectiveTo:{gte:today}}]}});if(groupPolicy)throw conflict("BILLING_ENROLLMENT_GROUP_POLICY_CONFLICT","هذه الخطة مطبقة بالفعل كرسوم افتراضية لإحدى مجموعات الطالب. لن ننشئ اشتراكًا عامًا مكررًا.");}const today=localInfo(new Date()).dateKey,start=d(body.startDate)!;const generationStart=d(body.allowHistoricalBackfill?body.startDate:today)!;const row=await prisma.studentBillingEnrollment.create({data:{id:randomUUID(),studentId:student.id,planId:plan.id,startDate:start,generationStartDate:generationStart,updatedAt:new Date()}});await audit(auth.user.id,"BILLING_ENROLLMENT_CREATED","STUDENT",student.id,student.placeId,{enrollmentId:row.id,planId:plan.id,startDate:body.startDate,generationStartDate:dateOnly(generationStart)});res.status(201).json({data:row});});

billingRouter.post("/billing/enrollments/:id/action",async(req,res)=>{const auth=req.auth!,body=z.object({action:z.enum(["PAUSE","RESUME","END"]),reason:z.string().trim().min(3).max(500),expectedVersion:z.number().int().min(1)}).parse(req.body),prisma=getPrisma();const row=await prisma.studentBillingEnrollment.findUnique({where:{id:req.params.id},include:{student:true}});if(!row)throw notFound("BILLING_ENROLLMENT_NOT_FOUND","ط§ط´طھط±ط§ظƒ ط§ظ„ط±ط³ظˆظ… ط؛ظٹط± ظ…ظˆط¬ظˆط¯");assertPlaceMutation(auth,"BILLING_MANAGE",row.student.placeId);if(row.version!==body.expectedVersion)throw conflict("VERSION_CONFLICT","طھظ… طھط¹ط¯ظٹظ„ ط§ظ„ط§ط´طھط±ط§ظƒ ط¨ظˆط§ط³ط·ط© ظ…ط³طھط®ط¯ظ… ط¢ط®ط±");const data:any={version:{increment:1}};if(body.action==="PAUSE"){data.state="PAUSED";data.pauseReason=body.reason;}else if(body.action==="RESUME"){data.state="ACTIVE";data.pauseReason=null;}else{data.state="ENDED";data.endDate=new Date();data.endedReason=body.reason;}const updated=await prisma.studentBillingEnrollment.update({where:{id:row.id},data});await audit(auth.user.id,"BILLING_ENROLLMENT_ACTION","STUDENT",row.studentId,row.student.placeId,{enrollmentId:row.id,action:body.action,reason:body.reason});res.json({data:updated});});

billingRouter.post("/billing/generate",async(req,res)=>{
 const auth=req.auth!,body=z.object({placeId:z.string().uuid(),asOf:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),includePerSession:z.boolean().default(true)}).parse(req.body),prisma=getPrisma();
 assertPlaceMutation(auth,"BILLING_MANAGE",body.placeId);
 const enrollments=await prisma.studentBillingEnrollment.findMany({where:{state:"ACTIVE",student:{placeId:body.placeId,status:"ACTIVE"},plan:{status:"ACTIVE"}},include:{student:true,plan:true}});
 let created=0,duplicates=0,exempted=0;
 for(const e of enrollments){
  const plan:any=e.plan;
  if(plan.type==="PER_SESSION"){
   if(!body.includePerSession)continue;
   const generationStartKey=dateOnly(e.generationStartDate);
   const rangeStart=localDateTimeToUtc(generationStartKey,0), rangeEnd=localDateTimeToUtc(addDays(d(body.asOf)!,1).toISOString().slice(0,10),0);
   const attendance=await prisma.attendanceRecord.findMany({where:{studentId:e.studentId,voidedAt:null,session:{placeId:body.placeId,scheduledStart:{gte:rangeStart,lt:rangeEnd}}},include:{session:true}});
   for(const a of attendance){
    if(a.exceptional&&!plan.chargeExceptionalAttendance)continue;if(!plan.chargeOnPresence)continue;
    const sessionDate=localInfo(a.session.scheduledStart).dateKey,dueDate=d(sessionDate)!;
    const r=await createCharge({studentId:e.studentId,placeId:body.placeId,createdByUserId:auth.user.id,enrollmentId:e.id,sourceSessionId:a.sessionId,sourceType:"PER_SESSION",sourceKey:`SESSION:${e.id}:${a.id}`,periodKey:`SESSION:${a.id}`,periodLabel:a.session.title??`ط­طµط© ${sessionDate}`,description:`${plan.name} - ${a.session.title??"ط­طµط©"}`,amountMinor:plan.amountMinor,currency:plan.currency,dueDate,graceDeadline:addDays(dueDate,plan.gracePeriodDays),reopenCancelledReasonPrefix:"ATTENDANCE_VOID:"});
    r.duplicate?duplicates++:created++;
   }
   continue;
  }
  const periods=billingPeriodsForPlan({name:plan.name,type:plan.type as BillingPlanType,amountMinor:plan.amountMinor,intervalMonths:plan.intervalMonths,anchorDate:plan.anchorDate?dateOnly(plan.anchorDate):null,firstDueDate:plan.firstDueDate?dateOnly(plan.firstDueDate):null,monthlyDueDay:plan.monthlyDueDay,yearlyRenewalMonth:plan.yearlyRenewalMonth,yearlyRenewalDay:plan.yearlyRenewalDay,termStart:plan.termStart?dateOnly(plan.termStart):null,termEnd:plan.termEnd?dateOnly(plan.termEnd):null,customSchedule:JSON.parse(plan.customScheduleJson??"[]")},dateOnly(e.startDate),dateOnly(e.generationStartDate),e.endDate?dateOnly(e.endDate):null,body.asOf);
  for(const period of periods){const due=d(period.dueDate)!;const r=await createCharge({studentId:e.studentId,placeId:body.placeId,createdByUserId:auth.user.id,enrollmentId:e.id,sourceType:plan.type,sourceKey:`PLAN:${e.id}:${period.key}`,periodKey:period.key,periodLabel:period.label,description:period.label,amountMinor:period.amountMinor,currency:plan.currency,dueDate:due,graceDeadline:addDays(due,plan.gracePeriodDays)});r.duplicate?duplicates++:created++;}
 }
 const groupRows=await prisma.studyGroup.findMany({where:{placeId:body.placeId},select:{id:true,name:true}}),groupIds=groupRows.map(g=>g.id),groupMap=new Map(groupRows.map(g=>[g.id,g]));
 const groupPolicies=groupIds.length?await prisma.groupBillingPolicy.findMany({where:{groupId:{in:groupIds},effectiveFrom:{lte:d(body.asOf)!}},orderBy:{effectiveFrom:"asc"}}):[];
 for(const policy of groupPolicies){
  const group=groupMap.get(policy.groupId);if(!group)continue;
  const snapshot=parsePlanSnapshot(policy),policyStart=dateOnly(policy.effectiveFrom),policyEnd=policy.effectiveTo?dateOnly(policy.effectiveTo):body.asOf;
  const periods=await prisma.groupMembershipPeriod.findMany({where:{groupId:policy.groupId,enrolledAt:{lte:d(body.asOf)!}},include:{student:true}});
  const overrides=await prisma.groupStudentFeeOverride.findMany({where:{groupId:policy.groupId},orderBy:{effectiveFrom:"desc"}});
  for(const membership of periods){
   const memberStart=dateOnly(membership.enrolledAt),memberEnd=membership.leftAt?dateOnly(membership.leftAt):body.asOf,startKey=dateMax(memberStart,policyStart),endKey=dateMin(body.asOf,policyEnd,memberEnd);if(startKey>endKey)continue;
   const legacy=await prisma.studentBillingEnrollment.findFirst({where:{studentId:membership.studentId,planId:policy.planId,state:{in:["ACTIVE","PAUSED"]}}});if(legacy)continue;
   if(snapshot.type==="PER_SESSION"){
    if(!body.includePerSession)continue;
    const rangeStart=localDateTimeToUtc(startKey,0),rangeEnd=localDateTimeToUtc(addDays(d(endKey)!,1).toISOString().slice(0,10),0);
    const attendance=await prisma.attendanceRecord.findMany({where:{studentId:membership.studentId,voidedAt:null,session:{groupId:policy.groupId,placeId:body.placeId,scheduledStart:{gte:rangeStart,lt:rangeEnd}}},include:{session:true}});
    for(const a of attendance){
     if(a.exceptional&&!snapshot.chargeExceptionalAttendance)continue;if(!snapshot.chargeOnPresence)continue;
     const sessionDate=localInfo(a.session.scheduledStart).dateKey,override=overrideAt(overrides,membership.studentId,sessionDate),dueDate=d(sessionDate)!;
     const r=await createCharge({studentId:membership.studentId,placeId:body.placeId,createdByUserId:auth.user.id,sourceSessionId:a.sessionId,groupId:policy.groupId,groupBillingPolicyId:policy.id,groupFeeOverrideId:override?.id??null,sourceType:"GROUP_PER_SESSION",sourceKey:`GROUP_SESSION:${policy.id}:${membership.studentId}:${a.id}`,periodKey:`SESSION:${a.id}`,periodLabel:a.session.title??`حصة ${sessionDate}`,description:`${group.name} - ${a.session.title??"حصة"}`,amountMinor:Number(override?.amountMinor??snapshot.amountMinor),currency:snapshot.currency??"EGP",dueDate,graceDeadline:addDays(dueDate,Number(snapshot.gracePeriodDays??0))});
     r.duplicate?duplicates++:created++;
    }
    continue;
   }
   const planForPeriods={...snapshot,type:snapshot.type as BillingPlanType,customSchedule:snapshot.customSchedule??[]};
   const duePeriods=billingPeriodsForPlan(planForPeriods,memberStart,startKey,endKey,body.asOf);
   for(const period of duePeriods){
    const override=overrideAt(overrides,membership.studentId,period.dueDate),due=d(period.dueDate)!;
    if(override?.kind==="EXEMPT"){exempted++;continue;}
    const r=await createCharge({studentId:membership.studentId,placeId:body.placeId,createdByUserId:auth.user.id,groupId:policy.groupId,groupBillingPolicyId:policy.id,groupFeeOverrideId:override?.id??null,sourceType:`GROUP_${snapshot.type}`,sourceKey:`GROUP:${policy.id}:${membership.studentId}:${period.key}`,periodKey:period.key,periodLabel:period.label,description:`${group.name} - ${period.label}`,amountMinor:Number(override?.amountMinor??period.amountMinor),currency:snapshot.currency??"EGP",dueDate:due,graceDeadline:addDays(due,Number(snapshot.gracePeriodDays??0))});
    r.duplicate?duplicates++:created++;
   }
  }
 }
 await audit(auth.user.id,"BILLING_GENERATED","PLACE",body.placeId,body.placeId,{asOf:body.asOf,created,duplicates,exempted});res.json({data:{created,duplicates,exempted}});
});

billingRouter.get("/billing/students/:studentId/account",async(req,res)=>{const auth=req.auth!,prisma=getPrisma();const student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student)throw notFound("STUDENT_NOT_FOUND","ط§ظ„ط·ط§ظ„ط¨ ط؛ظٹط± ظ…ظˆط¬ظˆط¯");assertPlaceView(auth,"BILLING_VIEW",student.placeId);const [position,enrollments]=await Promise.all([loadStudentFinanceDetail(student.id),prisma.studentBillingEnrollment.findMany({where:{studentId:student.id},include:{plan:true},orderBy:{createdAt:"desc"}})]);res.json({data:{student:{id:student.id,studentCode:student.studentCode,fullName:student.fullName,placeId:student.placeId},...position,enrollments}});});

billingRouter.post("/billing/charges/:id/adjust",async(req,res)=>{
  const auth=req.auth!,body=z.object({amountMinor:z.number().int().refine(x=>x!==0),reason:z.string().trim().min(3).max(500)}).parse(req.body),prisma=getPrisma();
  const charge=await prisma.billingCharge.findUnique({where:{id:req.params.id},include:{student:true}});
  if(!charge)throw notFound("CHARGE_NOT_FOUND","المطالبة غير موجودة");
  assertPlaceView(auth,"BILLING_MANAGE",charge.student.placeId);
  if(charge.status==="CANCELLED")throw conflict("CHARGE_CANCELLED","لا يمكن تعديل مطالبة ملغاة");
  const shift=await requireOpenFinanceShift(auth,charge.student.placeId);
  let row;
  try{row=await adjustCharge(charge.id,body.amountMinor,body.reason,auth.user.id,shift.id);}
  catch(e:any){
    if(e?.message==="CHARGE_ADJUSTMENT_BELOW_ZERO")throw conflict("CHARGE_ADJUSTMENT_BELOW_ZERO","لا يمكن خفض قيمة المطالبة لأقل من صفر");
    if(e?.message==="CHARGE_CANCELLED")throw conflict("CHARGE_CANCELLED","لا يمكن تعديل مطالبة ملغاة");
    throw e;
  }
  await audit(auth.user.id,"CHARGE_ADJUSTED","STUDENT",charge.studentId,charge.student.placeId,{chargeId:charge.id,amountMinor:body.amountMinor,reason:body.reason,shiftId:shift.id});
  res.status(201).json({data:row});
});

billingRouter.post("/billing/charges/:id/cancel",async(req,res)=>{
  const auth=req.auth!,body=z.object({reason:z.string().trim().min(3).max(500)}).parse(req.body),prisma=getPrisma();
  const charge=await prisma.billingCharge.findUnique({where:{id:req.params.id},include:{student:true}});
  if(!charge)throw notFound("CHARGE_NOT_FOUND","المطالبة غير موجودة");
  assertPlaceView(auth,"BILLING_MANAGE",charge.student.placeId);
  const shift=await requireOpenFinanceShift(auth,charge.student.placeId);
  const updated=await cancelCharge(charge.id,body.reason,auth.user.id,shift.id);
  await audit(auth.user.id,"CHARGE_CANCELLED","STUDENT",charge.studentId,charge.student.placeId,{chargeId:charge.id,reason:body.reason,shiftId:shift.id});
  res.json({data:updated});
});

