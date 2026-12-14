import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { KeyedSerialExecutor } from "@teacher-manager/domain";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { getPrisma } from "../db.js";
import { allocatePaymentToGroupCharges, allocateStudentCredit, appendFinanceTransaction, financeRequestHash, loadStudentFinanceDetail, loadStudentFinancePosition, nextReceiptNumber } from "../finance/finance-service.js";
import { conflict, notFound } from "../http-error.js";
import { identifyStudent } from "../student-identification.js";
import { triggerPaymentConfirmationAutomation } from "../automations/communication-automation-service.js";

export const paymentRouter=Router(); paymentRouter.use(requireAuth);
paymentRouter.use("/payments",(_req,_res,next)=>{try{assertLicensedFeature("finance");next();}catch(e){next(e);}});
const serial=new KeyedSerialExecutor();
const keySchema=z.string().trim().min(8).max(120);

paymentRouter.post("/payments/lookup",async(req,res)=>{
  const auth=req.auth!,body=z.object({credential:z.string().trim().min(1).max(300)}).parse(req.body),identified=await identifyStudent(body.credential),student=identified.student;
  assertPlaceView(auth,"PAYMENTS_VIEW",student.placeId);
  const position=await loadStudentFinancePosition(student.id);
  res.json({data:{student:{id:student.id,studentCode:student.studentCode,fullName:student.fullName,placeId:student.placeId,serviceStatus:student.serviceStatus},viaCard:identified.viaCard,summary:position.summary}});
});

paymentRouter.get("/payments/students/:studentId/account",async(req,res)=>{const auth=req.auth!,prisma=getPrisma(),student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student)throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود");assertPlaceView(auth,"PAYMENTS_VIEW",student.placeId);res.json({data:{student:{id:student.id,studentCode:student.studentCode,fullName:student.fullName,placeId:student.placeId},...(await loadStudentFinanceDetail(student.id))}});});

paymentRouter.post("/payments/groups/:groupId/students/:studentId/collect",async(req,res)=>{
  const auth=req.auth!,body=z.object({amountMinor:z.number().int().positive(),idempotencyKey:keySchema,note:z.string().trim().max(500).optional()}).parse(req.body),prisma=getPrisma();
  const group=await prisma.studyGroup.findUnique({where:{id:req.params.groupId}});if(!group||group.status==="ARCHIVED")throw notFound("GROUP_NOT_FOUND","المجموعة غير موجودة أو مؤرشفة");
  const student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student)throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود");
  assertPlaceMutation(auth,"PAYMENTS_COLLECT",group.placeId);
  if(student.placeId!==group.placeId)throw conflict("GROUP_STUDENT_PLACE_MISMATCH","الطالب والمجموعة ليسا في نفس المكان");
  const membership=await prisma.groupMembership.findFirst({where:{groupId:group.id,studentId:student.id,leftAt:null}});if(!membership)throw conflict("MEMBERSHIP_NOT_FOUND","الطالب غير منضم حاليًا للمجموعة");
  if(!auth.activePlaceId||auth.activePlaceId!==group.placeId)throw conflict("ACTIVE_PLACE_REQUIRED","يجب فتح مكان المجموعة قبل تحصيل الدفع");
  const shift=await prisma.workShift.findFirst({where:{userId:auth.user.id,placeId:group.placeId,status:"OPEN"},orderBy:{openedAt:"desc"}});if(!shift)throw conflict("OPEN_SHIFT_REQUIRED","يلزم شيفت مفتوح قبل تسجيل الدفع");
  const groupRemaining=async(db:any)=>{const charges=await db.billingCharge.findMany({where:{studentId:student.id,groupId:group.id,status:{not:"CANCELLED"}},include:{adjustments:true,allocations:{where:{status:"ACTIVE"},include:{payment:true}}}});return charges.reduce((sum:number,charge:any)=>{const gross=Math.max(0,Number(charge.amountMinor)+charge.adjustments.reduce((s:number,a:any)=>s+Number(a.amountMinor??0),0));const allocated=charge.allocations.filter((a:any)=>a.payment?.status==="POSTED").reduce((s:number,a:any)=>s+Number(a.amountMinor??0),0);return sum+Math.max(0,gross-allocated);},0);};
  const outstandingBefore=await groupRemaining(prisma);if(outstandingBefore<=0)throw conflict("GROUP_NO_OUTSTANDING_DUES","لا يوجد متبقي على الطالب داخل هذه المجموعة");
  if(body.amountMinor>outstandingBefore)throw conflict("GROUP_PAYMENT_EXCEEDS_REMAINING","قيمة التحصيل أكبر من المتبقي على الطالب داخل هذه المجموعة");
  const hash=financeRequestHash({studentId:student.id,groupId:group.id,amountMinor:body.amountMinor,note:body.note??null,paymentMethod:"CASH"});
  const result=await serial.run(`payment-key:${body.idempotencyKey}`,()=>serial.run(`payment-student:${student.id}`,async()=>{
    const existing=await prisma.payment.findUnique({where:{idempotencyKey:body.idempotencyKey},include:{allocations:true}});if(existing){if(existing.requestHash!==hash)throw conflict("IDEMPOTENCY_KEY_REUSED","مفتاح الدفع مستخدم لطلب مختلف");return {payment:existing,replayed:true,allocatedGroupMinor:existing.allocations.filter((a:any)=>a.status==="ACTIVE").reduce((s:number,a:any)=>s+Number(a.amountMinor??0),0)};}
    return prisma.$transaction(async(tx:any)=>{
      const replay=await tx.payment.findUnique({where:{idempotencyKey:body.idempotencyKey},include:{allocations:true}});if(replay){if(replay.requestHash!==hash)throw conflict("IDEMPOTENCY_KEY_REUSED","مفتاح الدفع مستخدم لطلب مختلف");return {payment:replay,replayed:true,allocatedGroupMinor:replay.allocations.filter((a:any)=>a.status==="ACTIVE").reduce((s:number,a:any)=>s+Number(a.amountMinor??0),0)};}
      const receiptNumber=await nextReceiptNumber(tx);const created=await tx.payment.create({data:{id:randomUUID(),studentId:student.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,receiptNumber,amountMinor:body.amountMinor,paymentMethod:"CASH",status:"POSTED",idempotencyKey:body.idempotencyKey,requestHash:hash,note:body.note??null}});
      await appendFinanceTransaction(tx,{studentId:student.id,placeId:group.placeId,shiftId:shift.id,createdByUserId:auth.user.id,transactionType:"PAYMENT",referenceType:"PAYMENT",referenceId:created.id,amountMinor:-body.amountMinor,metadata:{receiptNumber,paymentMethod:"CASH",groupId:group.id,collectionScope:"GROUP"}});
      const allocation=await allocatePaymentToGroupCharges(tx,created.id,student.id,group.id);if(allocation.remainingPaymentMinor!==0)throw conflict("GROUP_PAYMENT_ALLOCATION_INCOMPLETE","تعذر تخصيص قيمة التحصيل بالكامل على مستحقات المجموعة");
      return {payment:await tx.payment.findUnique({where:{id:created.id},include:{allocations:true}}),replayed:false,allocatedGroupMinor:allocation.allocatedMinor};
    });
  }));
  if(!result.replayed){await audit(auth.user.id,"GROUP_PAYMENT_COLLECTED","STUDENT",student.id,group.placeId,{groupId:group.id,paymentId:result.payment.id,receiptNumber:result.payment.receiptNumber,amountMinor:result.payment.amountMinor,shiftId:shift.id});try{await triggerPaymentConfirmationAutomation({paymentId:result.payment.id,studentId:student.id,placeId:group.placeId,actorId:auth.user.id,amountMinor:result.payment.amountMinor,receiptNumber:result.payment.receiptNumber});}catch(error){console.warn("Payment communication automation failed",error instanceof Error?error.message:"unknown");}}
  const outstandingAfter=await groupRemaining(prisma);res.status(result.replayed?200:201).json({data:{...result,groupId:group.id,groupOutstandingMinorBefore:outstandingBefore,groupOutstandingMinorAfter:outstandingAfter}});
});

paymentRouter.post("/payments/students/:studentId/collect",async(req,res)=>{
  const auth=req.auth!,body=z.object({amountMinor:z.number().int().positive(),idempotencyKey:keySchema,note:z.string().trim().max(500).optional()}).parse(req.body),prisma=getPrisma(),student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student)throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود");assertPlaceMutation(auth,"PAYMENTS_COLLECT",student.placeId);
  if(!auth.activePlaceId||auth.activePlaceId!==student.placeId)throw conflict("ACTIVE_PLACE_REQUIRED","يجب فتح مكان الطالب قبل تحصيل الدفع");
  const shift=await prisma.workShift.findFirst({where:{userId:auth.user.id,placeId:student.placeId,status:"OPEN"},orderBy:{openedAt:"desc"}});if(!shift)throw conflict("OPEN_SHIFT_REQUIRED","يلزم شيفت مفتوح قبل تسجيل الدفع");
  const hash=financeRequestHash({studentId:student.id,amountMinor:body.amountMinor,note:body.note??null,paymentMethod:"CASH"});
  const result=await serial.run(`payment-key:${body.idempotencyKey}`,()=>serial.run(`payment-student:${student.id}`,async()=>{
    const existing=await prisma.payment.findUnique({where:{idempotencyKey:body.idempotencyKey},include:{allocations:true}});if(existing){if(existing.requestHash!==hash)throw conflict("IDEMPOTENCY_KEY_REUSED","مفتاح الدفع مستخدم لطلب مختلف");return {payment:existing,replayed:true};}
    return prisma.$transaction(async(tx:any)=>{
      const replay=await tx.payment.findUnique({where:{idempotencyKey:body.idempotencyKey},include:{allocations:true}});if(replay){if(replay.requestHash!==hash)throw conflict("IDEMPOTENCY_KEY_REUSED","مفتاح الدفع مستخدم لطلب مختلف");return {payment:replay,replayed:true};}
      const receiptNumber=await nextReceiptNumber(tx);const payment=await tx.payment.create({data:{id:randomUUID(),studentId:student.id,placeId:student.placeId,shiftId:shift.id,createdByUserId:auth.user.id,receiptNumber,amountMinor:body.amountMinor,paymentMethod:"CASH",status:"POSTED",idempotencyKey:body.idempotencyKey,requestHash:hash,note:body.note??null}});
      await appendFinanceTransaction(tx,{studentId:student.id,placeId:student.placeId,shiftId:shift.id,createdByUserId:auth.user.id,transactionType:"PAYMENT",referenceType:"PAYMENT",referenceId:payment.id,amountMinor:-body.amountMinor,metadata:{receiptNumber,paymentMethod:"CASH"}});
      await allocateStudentCredit(tx,student.id);return {payment:await tx.payment.findUnique({where:{id:payment.id},include:{allocations:true}}),replayed:false};
    });
  }));
  if(!result.replayed){
    await audit(auth.user.id,"PAYMENT_COLLECTED","STUDENT",student.id,student.placeId,{paymentId:result.payment.id,receiptNumber:result.payment.receiptNumber,amountMinor:result.payment.amountMinor,shiftId:shift.id});
    try{await triggerPaymentConfirmationAutomation({paymentId:result.payment.id,studentId:student.id,placeId:student.placeId,actorId:auth.user.id,amountMinor:result.payment.amountMinor,receiptNumber:result.payment.receiptNumber});}catch(error){console.warn("Payment communication automation failed",error instanceof Error?error.message:"unknown");}
  }
  res.status(result.replayed?200:201).json({data:{...result,summary:(await loadStudentFinancePosition(student.id)).summary}});
});

paymentRouter.post("/payments/:id/reverse",async(req,_res)=>{
  const auth=req.auth!,prisma=getPrisma(),payment=await prisma.payment.findUnique({where:{id:req.params.id}});
  if(!payment)throw notFound("PAYMENT_NOT_FOUND","الدفعة غير موجودة");
  assertPlaceView(auth,"PAYMENTS_VIEW",payment.placeId);
  throw conflict("PAYMENT_IMMUTABLE","لا يمكن تعديل أو عكس دفعة تم تسجيلها. إذا تم تسجيل مبلغ بالخطأ يتحمل مسجل العملية مسؤولية فرق الشيفت، وأي رد أموال حقيقي يسجل كعملية مالية مستقلة.");
});

paymentRouter.get("/payments",async(req,res)=>{const auth=req.auth!,placeId=String(req.query.placeId??"").trim(),prisma=getPrisma();if(placeId)assertPlaceView(auth,"PAYMENTS_VIEW",placeId);const where:any={};if(placeId)where.placeId=placeId;else if(auth.user.role!=="OWNER")where.placeId={in:auth.accessiblePlaceIds};const rows=await prisma.payment.findMany({where,include:{student:true,allocations:true},orderBy:{occurredAt:"desc"},take:300});res.json({data:rows});});
