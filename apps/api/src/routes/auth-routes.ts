import { randomBytes, randomUUID } from "node:crypto";
import { normalizeArabicSearch, normalizeGroupName, normalizePhone } from "@teacher-manager/domain";
import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { conflict, forbidden, notFound, unauthorized } from "../http-error.js";
import { hashPassword, verifyPassword } from "../security/password.js";
import { getRequestSessionToken, hashSessionToken, requireAuth } from "../auth/context.js";
import { getRuntimeEntitlement } from "../runtime-entitlement.js";

const email=z.string().trim().email().transform(v=>v.toLowerCase());
const password=z.string().min(8).max(128);
export const authRouter=Router();

authRouter.get("/bootstrap/status",async(_req,res)=>{const owner=await getPrisma().user.findFirst({where:{role:"OWNER"},select:{id:true}});res.json({data:{ownerExists:Boolean(owner)}});});

authRouter.post("/bootstrap/owner",async(req,res)=>{
  const body=z.object({displayName:z.string().trim().min(2).max(120),email,password}).parse(req.body);
  const prisma=getPrisma();
  const owner=await prisma.user.findFirst({where:{role:"OWNER"}}); if(owner) throw conflict("OWNER_EXISTS","تم إنشاء المدرس الأساسي بالفعل");
  const user=await prisma.user.create({data:{id:randomUUID(),displayName:body.displayName,email:body.email,role:"OWNER",passwordHash:hashPassword(body.password),mustChangePassword:false,updatedAt:new Date()}});
  await audit(user.id,"OWNER_BOOTSTRAPPED","USER",user.id,null,{email:user.email});
  res.status(201).json({data:{id:user.id,email:user.email,displayName:user.displayName}});
});



authRouter.post("/bootstrap/workspace",requireAuth,async(req,res)=>{
  const auth=req.auth!; if(auth.user.role!=="OWNER") throw forbidden("OWNER_ONLY","إعداد مساحة العمل الأولى للمدرس الأساسي فقط");
  const body=z.object({
    placeName:z.string().trim().min(2).max(120),
    group:z.object({name:z.string().trim().min(2).max(120),subject:z.string().trim().max(120).optional(),gradeLevel:z.string().trim().max(120).optional(),academicYear:z.string().trim().max(40).optional(),capacity:z.number().int().min(1).max(500).default(40)}),
    student:z.object({fullName:z.string().trim().min(2).max(160),studentCode:z.string().trim().min(2).max(50).regex(/^[A-Za-z0-9_-]+$/).optional(),phone:z.string().trim().max(30).optional(),guardianName:z.string().trim().min(2).max(160).optional(),guardianPhone:z.string().trim().max(30).optional(),guardianEmail:z.string().trim().email().max(254).optional()}).optional()
  }).parse(req.body);
  const prisma=getPrisma();
  if(await prisma.place.count()) throw conflict("WORKSPACE_ALREADY_INITIALIZED","تم إعداد مساحة العمل الأولى بالفعل");
  if(body.student&&!getRuntimeEntitlement()) throw conflict("ENTITLEMENT_CONTEXT_REQUIRED","لا توجد جلسة ترخيص تشغيلية");
  const placeId=randomUUID(),groupId=randomUUID(),shiftId=randomUUID(),studentId=body.student?randomUUID():null;
  const result=await prisma.$transaction(async tx=>{
    const place=await tx.place.create({data:{id:placeId,name:body.placeName,updatedAt:new Date()}});
    const group=await tx.studyGroup.create({data:{id:groupId,name:body.group.name,normalizedName:normalizeGroupName(body.group.name),subject:body.group.subject??null,gradeLevel:body.group.gradeLevel??null,academicYear:body.group.academicYear??null,capacity:body.group.capacity,placeId,teacherUserId:auth.user.id,updatedAt:new Date()}});
    const shift=await tx.workShift.create({data:{id:shiftId,userId:auth.user.id,placeId,status:"OPEN"}});
    let student=null;
    if(body.student&&studentId){
      const max=await tx.student.aggregate({_max:{activationOrdinal:true}}),activationOrdinal=(max._max.activationOrdinal??0)+1,serviceStatus="PENDING_PAYMENT",studentCode=(body.student.studentCode??`STU-${String(activationOrdinal).padStart(6,"0")}`).toUpperCase();
      student=await tx.student.create({data:{id:studentId,studentCode,fullName:body.student.fullName,normalizedName:normalizeArabicSearch(body.student.fullName),phone:body.student.phone?normalizePhone(body.student.phone):null,guardianName:body.student.guardianName??null,guardianPhone:body.student.guardianPhone?normalizePhone(body.student.guardianPhone):null,guardianEmail:body.student.guardianEmail?.toLowerCase()??null,gradeLevel:body.group.gradeLevel??null,academicYear:body.group.academicYear??null,placeId,activationOrdinal,serviceStatus,updatedAt:new Date()}});
      const now=new Date(); await tx.groupMembership.create({data:{groupId,studentId,enrolledAt:now}}); await tx.groupMembershipPeriod.create({data:{id:randomUUID(),groupId,studentId,enrolledAt:now}});
    }
    await tx.auditLog.createMany({data:[
      {id:randomUUID(),actorId:auth.user.id,eventType:"FIRST_WORKSPACE_BOOTSTRAPPED",entityType:"PLACE",entityId:placeId,placeId,payload:JSON.stringify({groupId,studentId})},
      {id:randomUUID(),actorId:auth.user.id,eventType:"GROUP_CREATED",entityType:"GROUP",entityId:groupId,placeId,payload:JSON.stringify({name:group.name,onboarding:true})},
      ...(student?[{id:randomUUID(),actorId:auth.user.id,eventType:"STUDENT_CREATED",entityType:"STUDENT",entityId:student.id,placeId,payload:JSON.stringify({studentCode:student.studentCode,onboarding:true})}]:[])
    ]});
    return {place,group,student,shift};
  });
  res.status(201).json({data:result});
});

authRouter.post("/auth/login",async(req,res)=>{
  const body=z.object({email,password}).parse(req.body); const prisma=getPrisma();
  const user=await prisma.user.findUnique({where:{email:body.email}});
  if(!user||user.status!=="ACTIVE"||!verifyPassword(body.password,user.passwordHash)) throw unauthorized("LOGIN_INVALID","بيانات الدخول غير صحيحة");
  const token=randomBytes(32).toString("base64url"); const expiresAt=new Date(Date.now()+12*60*60*1000);
  await prisma.localSession.create({data:{id:randomUUID(),userId:user.id,tokenHash:hashSessionToken(token),sessionVersion:user.sessionVersion,expiresAt}});
  let existing=await prisma.workShift.findFirst({where:{userId:user.id,status:"OPEN"}});
  const places=user.role==="OWNER"?await prisma.place.findMany({where:{status:"ACTIVE"},select:{id:true}}):await prisma.place.findMany({where:{status:"ACTIVE",accesses:{some:{userId:user.id}}},select:{id:true}});
  const allowedIds=new Set(places.map(p=>p.id));
  if(existing&&!allowedIds.has(existing.placeId)){await prisma.workShift.update({where:{id:existing.id},data:{status:"CLOSED",closedAt:new Date(),closeReason:"PLACE_ACCESS_REVOKED"}});existing=null;}
  if(!existing&&places.length===1) await prisma.workShift.create({data:{id:randomUUID(),userId:user.id,placeId:places[0]!.id,status:"OPEN"}});
  await audit(user.id,"USER_LOGGED_IN","USER",user.id,null,{});
  res.cookie("tm_session",token,{httpOnly:true,sameSite:"strict",secure:false,path:"/",expires:expiresAt});
  res.json({data:{expiresAt:expiresAt.toISOString(),mustChangePassword:user.mustChangePassword}});
});

authRouter.post("/auth/logout",requireAuth,async(req,res)=>{
  const token=getRequestSessionToken(req); const prisma=getPrisma();
  await prisma.localSession.updateMany({where:{tokenHash:hashSessionToken(token),revokedAt:null},data:{revokedAt:new Date()}});
  res.clearCookie("tm_session",{httpOnly:true,sameSite:"strict",secure:false,path:"/"});
  res.json({data:{ok:true}});
});

authRouter.post("/auth/change-password",requireAuth,async(req,res)=>{
  const body=z.object({currentPassword:password,newPassword:password}).parse(req.body); const prisma=getPrisma(); const auth=req.auth!;
  const user=await prisma.user.findUnique({where:{id:auth.user.id}}); if(!user) throw notFound("USER_NOT_FOUND","المستخدم غير موجود");
  if(!verifyPassword(body.currentPassword,user.passwordHash)) throw unauthorized("PASSWORD_INVALID","كلمة المرور الحالية غير صحيحة");
  await prisma.$transaction(async tx=>{
    await tx.user.update({where:{id:user.id},data:{passwordHash:hashPassword(body.newPassword),mustChangePassword:false,sessionVersion:{increment:1}}});
    await tx.localSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
  });
  await audit(user.id,"PASSWORD_CHANGED","USER",user.id,null,{}); res.clearCookie("tm_session",{httpOnly:true,sameSite:"strict",secure:false,path:"/"}); res.json({data:{ok:true,reauthenticate:true}});
});

authRouter.get("/auth/me",requireAuth,async(req,res)=>res.json({data:{...req.auth,features:getRuntimeEntitlement()?.features??{}}}));
