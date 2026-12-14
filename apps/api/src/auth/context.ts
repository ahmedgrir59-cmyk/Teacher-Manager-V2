import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { PermissionKey } from "@teacher-manager/domain";
import { canAccessPlace, canMutateAtPlace, canUsePermission } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { forbidden, unauthorized } from "../http-error.js";
import { getRuntimeEntitlement } from "../runtime-entitlement.js";

export type AuthContext = {
  user: { id:string; email:string; displayName:string; role:"OWNER"|"ASSISTANT"; mustChangePassword:boolean };
  permissions: PermissionKey[];
  accessiblePlaceIds: string[];
  activePlaceId: string|null;
};

declare global { namespace Express { interface Request { auth?: AuthContext } } }
export const hashSessionToken=(token:string)=>createHash("sha256").update(token).digest("hex");
export function getRequestSessionToken(req:Request){
  const header=req.header("authorization")??"";
  if(header.startsWith("Bearer ")) return header.slice(7);
  const cookieHeader=req.header("cookie")??"";
  for(const chunk of cookieHeader.split(";")){const [rawKey,...rest]=chunk.trim().split("=");if(rawKey==="tm_session")return decodeURIComponent(rest.join("="));}
  return "";
}

export async function requireAuth(req:Request,_res:Response,next:NextFunction) {
  try {
    const token=getRequestSessionToken(req);
    if(!token) throw unauthorized("AUTH_REQUIRED","يلزم تسجيل الدخول");
    const prisma=getPrisma(); const now=new Date();
    const session=await prisma.localSession.findUnique({where:{tokenHash:hashSessionToken(token)},include:{user:{include:{placeAccesses:true,permissionGrants:true}}}});
    if(!session||session.revokedAt||session.expiresAt<=now||session.user.status!=="ACTIVE"||session.sessionVersion!==session.user.sessionVersion) throw unauthorized("SESSION_INVALID","الجلسة غير صالحة");
    const active=await prisma.workShift.findFirst({where:{userId:session.userId,status:"OPEN"},orderBy:{openedAt:"desc"}});
    const role=session.user.role==="OWNER"?"OWNER":"ASSISTANT";
    const places=role==="OWNER"?(await prisma.place.findMany({where:{status:"ACTIVE"},select:{id:true}})).map(x=>x.id):session.user.placeAccesses.map(x=>x.placeId);
    req.auth={user:{id:session.user.id,email:session.user.email,displayName:session.user.displayName,role,mustChangePassword:session.user.mustChangePassword},permissions:session.user.permissionGrants.map(x=>x.permissionKey as PermissionKey),accessiblePlaceIds:places,activePlaceId:active?.placeId??null};
    next();
  } catch(error){ next(error); }
}
export function assertPermission(auth:AuthContext, permission:PermissionKey){ if(!canUsePermission({...auth,role:auth.user.role},permission)) throw forbidden("PERMISSION_DENIED","ليست لديك الصلاحية المطلوبة"); }
export function assertPlaceView(auth:AuthContext,permission:PermissionKey,placeId:string){ assertPermission(auth,permission); if(!canAccessPlace({...auth,role:auth.user.role},placeId)) throw forbidden("PLACE_ACCESS_DENIED","المكان خارج نطاق صلاحيتك"); }
export function assertPlaceMutation(auth:AuthContext,permission:PermissionKey,placeId:string){ if(!canMutateAtPlace({...auth,role:auth.user.role},permission,placeId)) { assertPlaceView(auth,permission,placeId); throw forbidden("ACTIVE_PLACE_REQUIRED","يجب فتح المكان كمساحة العمل الحالية قبل التعديل"); } }

export function assertLicensedFeature(feature:string){ const entitlement=getRuntimeEntitlement(); if(!entitlement||entitlement.features[feature]!==true) throw forbidden("FEATURE_NOT_LICENSED","الميزة غير مفعلة في الترخيص الحالي"); }
