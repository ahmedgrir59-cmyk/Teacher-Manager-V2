import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { isPermissionKey, permissionKeys } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertPermission, requireAuth } from "../auth/context.js";
import { badRequest, conflict, forbidden, notFound } from "../http-error.js";
import { hashPassword } from "../security/password.js";

export const adminRouter=Router(); adminRouter.use(requireAuth);
const activeStatus=z.enum(["ACTIVE","INACTIVE"]);

adminRouter.get("/permissions/catalog",async(req,res)=>{const auth=req.auth!;assertPermission(auth,"ASSISTANTS_MANAGE");res.json({data:permissionKeys});});

adminRouter.get("/places",async(req,res)=>{
  const auth=req.auth!, prisma=getPrisma();
  const where=auth.user.role==="OWNER"?{}:{accesses:{some:{userId:auth.user.id}}};
  const rows=await prisma.place.findMany({where,orderBy:{name:"asc"}}); res.json({data:rows});
});
adminRouter.post("/places",async(req,res)=>{
  const auth=req.auth!; assertPermission(auth,"PLACES_MANAGE"); if(auth.user.role!=="OWNER") throw forbidden("OWNER_ONLY","إدارة الأماكن للمدرس الأساسي فقط");
  const body=z.object({name:z.string().trim().min(2).max(120),notes:z.string().trim().max(500).optional()}).parse(req.body); const prisma=getPrisma();
  try { const p=await prisma.place.create({data:{id:randomUUID(),name:body.name,notes:body.notes??null,updatedAt:new Date()}}); await audit(auth.user.id,"PLACE_CREATED","PLACE",p.id,p.id,{name:p.name}); res.status(201).json({data:p}); }
  catch(e:any){ if(String(e?.message).includes("Unique")) throw conflict("PLACE_NAME_EXISTS","اسم المكان مستخدم بالفعل"); throw e; }
});
adminRouter.patch("/places/:id",async(req,res)=>{
  const auth=req.auth!; assertPermission(auth,"PLACES_MANAGE"); if(auth.user.role!=="OWNER") throw forbidden("OWNER_ONLY","إدارة الأماكن للمدرس الأساسي فقط");
  const body=z.object({name:z.string().trim().min(2).max(120).optional(),notes:z.string().trim().max(500).nullable().optional(),status:activeStatus.optional()}).parse(req.body); const prisma=getPrisma();
  const current=await prisma.place.findUnique({where:{id:req.params.id}}); if(!current) throw notFound("PLACE_NOT_FOUND","المكان غير موجود");
  if(body.status==="INACTIVE") { const open=await prisma.workShift.count({where:{placeId:current.id,status:"OPEN"}}); if(open) throw conflict("PLACE_HAS_OPEN_SHIFT","لا يمكن إيقاف مكان عليه شيفت مفتوح"); }
  const data:Prisma.PlaceUpdateInput={}; if(body.name!==undefined)data.name=body.name; if(body.notes!==undefined)data.notes=body.notes; if(body.status!==undefined)data.status=body.status;
  const p=await prisma.place.update({where:{id:current.id},data}); await audit(auth.user.id,"PLACE_UPDATED","PLACE",p.id,p.id,body); res.json({data:p});
});

adminRouter.get("/assistants",async(req,res)=>{
  const auth=req.auth!; assertPermission(auth,"ASSISTANTS_MANAGE"); const rows=await getPrisma().user.findMany({where:{role:"ASSISTANT"},include:{placeAccesses:true,permissionGrants:true},orderBy:{displayName:"asc"}});
  res.json({data:rows.map(u=>({id:u.id,email:u.email,displayName:u.displayName,status:u.status,mustChangePassword:u.mustChangePassword,placeIds:u.placeAccesses.map(x=>x.placeId),permissions:u.permissionGrants.map(x=>x.permissionKey)}))});
});
adminRouter.post("/assistants",async(req,res)=>{
  const auth=req.auth!; assertPermission(auth,"ASSISTANTS_MANAGE"); if(auth.user.role!=="OWNER") throw forbidden("OWNER_ONLY","إدارة المساعدين للمدرس الأساسي فقط");
  const body=z.object({displayName:z.string().trim().min(2).max(120),email:z.string().trim().email().transform(v=>v.toLowerCase()),temporaryPassword:z.string().min(8).max(128),placeIds:z.array(z.string().uuid()).min(1),permissions:z.array(z.string()).default([])}).parse(req.body);
  if(body.permissions.some(p=>!isPermissionKey(p))) throw badRequest("PERMISSION_INVALID","يوجد مفتاح صلاحية غير صحيح"); const prisma=getPrisma();
  const found=await prisma.place.count({where:{id:{in:body.placeIds},status:"ACTIVE"}}); if(found!==new Set(body.placeIds).size) throw badRequest("PLACE_INVALID","يوجد مكان غير صالح");
  const u=await prisma.user.create({data:{id:randomUUID(),displayName:body.displayName,email:body.email,role:"ASSISTANT",passwordHash:hashPassword(body.temporaryPassword),mustChangePassword:true,updatedAt:new Date(),placeAccesses:{create:[...new Set(body.placeIds)].map(placeId=>({placeId}))},permissionGrants:{create:[...new Set(body.permissions)].map(permissionKey=>({permissionKey}))}}});
  await audit(auth.user.id,"ASSISTANT_CREATED","USER",u.id,null,{placeIds:body.placeIds,permissions:body.permissions}); res.status(201).json({data:{id:u.id,email:u.email,displayName:u.displayName}});
});
adminRouter.patch("/assistants/:id",async(req,res)=>{
  const auth=req.auth!; assertPermission(auth,"ASSISTANTS_MANAGE"); if(auth.user.role!=="OWNER") throw forbidden("OWNER_ONLY","إدارة المساعدين للمدرس الأساسي فقط");
  const body=z.object({displayName:z.string().trim().min(2).max(120).optional(),status:activeStatus.optional(),placeIds:z.array(z.string().uuid()).min(1).optional(),permissions:z.array(z.string()).optional()}).parse(req.body);
  if(body.permissions?.some(p=>!permissionKeys.includes(p as any))) throw badRequest("PERMISSION_INVALID","يوجد مفتاح صلاحية غير صحيح"); const prisma=getPrisma(); const user=await prisma.user.findFirst({where:{id:req.params.id,role:"ASSISTANT"}}); if(!user) throw notFound("ASSISTANT_NOT_FOUND","المساعد غير موجود");
  if(body.placeIds){ const count=await prisma.place.count({where:{id:{in:body.placeIds},status:"ACTIVE"}}); if(count!==new Set(body.placeIds).size) throw badRequest("PLACE_INVALID","يوجد مكان غير صالح"); }
  await prisma.$transaction(async tx=>{
    const userData:any={}; if(body.displayName!==undefined)userData.displayName=body.displayName;if(body.status!==undefined)userData.status=body.status;if(Object.keys(userData).length)await tx.user.update({where:{id:user.id},data:userData});
    if(body.placeIds){await tx.placeAccess.deleteMany({where:{userId:user.id}});await tx.placeAccess.createMany({data:[...new Set(body.placeIds)].map(placeId=>({userId:user.id,placeId}))});}
    if(body.permissions){await tx.permissionGrant.deleteMany({where:{userId:user.id}});if(body.permissions.length)await tx.permissionGrant.createMany({data:[...new Set(body.permissions)].map(permissionKey=>({userId:user.id,permissionKey}))});}
    const shift=await tx.workShift.findFirst({where:{userId:user.id,status:"OPEN"}});
    const accessRevoked=Boolean(shift&&body.placeIds&&!body.placeIds.includes(shift.placeId));
    if(body.status==="INACTIVE"||accessRevoked){if(body.status==="INACTIVE")await tx.localSession.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});if(shift)await tx.workShift.update({where:{id:shift.id},data:{status:"CLOSED",closedAt:new Date(),closeReason:body.status==="INACTIVE"?"ASSISTANT_DISABLED":"PLACE_ACCESS_REVOKED"}});}
  });
  await audit(auth.user.id,"ASSISTANT_UPDATED","USER",user.id,null,body); res.json({data:{ok:true}});
});
