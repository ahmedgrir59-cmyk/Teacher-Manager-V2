import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { requireAuth } from "../auth/context.js";
import { conflict, forbidden, notFound } from "../http-error.js";
export const operationalContextRouter=Router(); operationalContextRouter.use(requireAuth);

async function accessiblePlaces(auth:any){ const prisma=getPrisma(); return auth.user.role==="OWNER"?prisma.place.findMany({where:{status:"ACTIVE"},orderBy:{name:"asc"}}):prisma.place.findMany({where:{status:"ACTIVE",accesses:{some:{userId:auth.user.id}}},orderBy:{name:"asc"}}); }
operationalContextRouter.get("/auth/operational-context",async(req,res)=>{ const auth=req.auth!, places=await accessiblePlaces(auth); const shift=await getPrisma().workShift.findFirst({where:{userId:auth.user.id,status:"OPEN"},include:{place:true}}); res.json({data:{places,currentShift:shift,activePlaceId:shift?.placeId??null,status:shift?"READY":places.length?"NEEDS_SELECTION":"ERROR"}}); });
operationalContextRouter.post("/auth/operational-context/select",async(req,res)=>{
  const auth=req.auth!, body=z.object({placeId:z.string().uuid()}).parse(req.body), prisma=getPrisma(); const places=await accessiblePlaces(auth); if(!places.some(p=>p.id===body.placeId)) throw forbidden("PLACE_ACCESS_DENIED","المكان خارج نطاق صلاحيتك");
  const result=await prisma.$transaction(async tx=>{
    const current=await tx.workShift.findFirst({where:{userId:auth.user.id,status:"OPEN"}});
    if(current?.placeId===body.placeId)return current;
    if(current){
      const [collections,reversals,transactions,sensitiveActions]=await Promise.all([
        tx.payment.count({where:{shiftId:current.id}}),
        tx.payment.count({where:{reversalShiftId:current.id}}),
        tx.financeTransaction.count({where:{shiftId:current.id}}),
        tx.financeActionEvent.count({where:{shiftId:current.id}})
      ]);
      if(collections>0||reversals>0||transactions>0||sensitiveActions>0)throw conflict("SHIFT_SETTLEMENT_REQUIRED","يوجد شيفت مالي مفتوح. أغلق الشيفت وسوِّ النقدية أولًا قبل تغيير المكان.");
      await tx.workShift.update({where:{id:current.id},data:{status:"CLOSED",closedAt:new Date(),closeReason:"PLACE_SWITCH"}});
    }
    return tx.workShift.create({data:{id:randomUUID(),userId:auth.user.id,placeId:body.placeId,status:"OPEN"}});
  });
  await audit(auth.user.id,"ACTIVE_PLACE_SELECTED","WORK_SHIFT",result.id,body.placeId,{}); res.json({data:{activePlaceId:body.placeId,currentShift:result}});
});

operationalContextRouter.get("/auth/shifts/history",async(req,res)=>{
  const auth=req.auth!,query=z.object({userId:z.string().uuid().optional(),limit:z.coerce.number().int().min(1).max(500).default(100)}).parse(req.query),targetUserId=query.userId??auth.user.id;
  if(targetUserId!==auth.user.id&&auth.user.role!=="OWNER")throw forbidden("SHIFT_HISTORY_FORBIDDEN","لا يمكنك عرض سجل شيفتات مستخدم آخر");
  const rows=await getPrisma().workShift.findMany({where:{userId:targetUserId},include:{place:true,user:{select:{id:true,displayName:true,email:true,role:true}}},orderBy:{openedAt:"desc"},take:query.limit});
  res.json({data:rows});
});

operationalContextRouter.get("/auth/shifts/:id/financial-summary",async(req,res)=>{
  const auth=req.auth!,prisma=getPrisma(),shift=await prisma.workShift.findUnique({where:{id:req.params.id},include:{place:true,user:{select:{id:true,displayName:true,email:true,role:true}}}});
  if(!shift)throw notFound("SHIFT_NOT_FOUND","الشيفت غير موجود");
  if(shift.userId!==auth.user.id&&auth.user.role!=="OWNER")throw forbidden("SHIFT_HISTORY_FORBIDDEN","لا يمكنك عرض تفاصيل شيفت مستخدم آخر");
  const [collections,reversals,transactions,sensitiveActions]=await Promise.all([
    prisma.payment.findMany({where:{shiftId:shift.id},include:{student:{select:{id:true,fullName:true,studentCode:true}},collectedBy:{select:{id:true,displayName:true,email:true,role:true}},allocations:{include:{charge:{select:{id:true,groupId:true,periodKey:true,periodLabel:true,description:true,dueDate:true}}}}},orderBy:{occurredAt:"asc"}}),
    prisma.payment.findMany({where:{reversalShiftId:shift.id,status:"REVERSED"},include:{student:{select:{id:true,fullName:true,studentCode:true}},reversedBy:{select:{id:true,displayName:true,email:true,role:true}}},orderBy:{reversedAt:"asc"}}),
    prisma.financeTransaction.findMany({where:{shiftId:shift.id},orderBy:{occurredAt:"asc"}}),
    prisma.financeActionEvent.findMany({where:{shiftId:shift.id},orderBy:{occurredAt:"asc"}})
  ]);
  const parseMetadata=(value:string)=>{try{return JSON.parse(value||"{}")}catch{return {}}};
  const parsedTransactions=transactions.map(row=>({...row,metadata:parseMetadata(row.metadataJson)}));
  const chargeIds=new Set<string>(),groupIds=new Set<string>(),studentIds=new Set<string>(),userIds=new Set<string>();
  if(shift.cashSettledByUserId)userIds.add(shift.cashSettledByUserId);
  for(const row of collections){studentIds.add(row.studentId);userIds.add(row.createdByUserId);for(const allocation of row.allocations)if(allocation.charge.groupId)groupIds.add(allocation.charge.groupId);}
  for(const row of reversals){studentIds.add(row.studentId);if(row.reversedByUserId)userIds.add(row.reversedByUserId);}
  for(const row of parsedTransactions){studentIds.add(row.studentId);userIds.add(row.createdByUserId);const chargeId=row.referenceType==="BILLING_CHARGE_CANCEL"?row.referenceId:String(row.metadata?.chargeId??"");if(chargeId)chargeIds.add(chargeId);if(row.metadata?.groupId)groupIds.add(String(row.metadata.groupId));}
  for(const row of sensitiveActions){studentIds.add(row.studentId);userIds.add(row.createdByUserId);groupIds.add(row.groupId);}
  const charges=chargeIds.size?await prisma.billingCharge.findMany({where:{id:{in:[...chargeIds]}},select:{id:true,studentId:true,groupId:true,description:true,periodKey:true,periodLabel:true,dueDate:true,amountMinor:true}}):[];
  for(const charge of charges)if(charge.groupId)groupIds.add(charge.groupId);
  const [users,students,groups]=await Promise.all([
    userIds.size?prisma.user.findMany({where:{id:{in:[...userIds]}},select:{id:true,displayName:true,email:true,role:true}}):[],
    studentIds.size?prisma.student.findMany({where:{id:{in:[...studentIds]}},select:{id:true,fullName:true,studentCode:true}}):[],
    groupIds.size?prisma.studyGroup.findMany({where:{id:{in:[...groupIds]}},select:{id:true,name:true,gradeLevel:true,placeId:true}}):[]
  ]);
  const userMap=new Map<string,any>(users.map(row=>[row.id,row])),studentMap=new Map<string,any>(students.map(row=>[row.id,row])),groupMap=new Map<string,any>(groups.map(row=>[row.id,row])),chargeMap=new Map<string,any>(charges.map(row=>[row.id,row]));
  const collectionRows=collections.map(row=>({...row,collector:row.collectedBy,allocations:row.allocations.map(allocation=>({...allocation,charge:{...allocation.charge,group:allocation.charge.groupId?(groupMap.get(allocation.charge.groupId)??null):null}}))}));
  const reversalRows=reversals.map(row=>({...row,reversedByUser:row.reversedBy??null}));
  const transactionRows=parsedTransactions.map((row:any)=>{const chargeId=row.referenceType==="BILLING_CHARGE_CANCEL"?row.referenceId:String(row.metadata?.chargeId??""),charge=chargeId?chargeMap.get(chargeId):null;return {...row,actor:userMap.get(row.createdByUserId)??null,student:studentMap.get(row.studentId)??null,charge:charge?{...charge,group:charge.groupId?(groupMap.get(charge.groupId)??null):null}:null};});
  const actionRows=sensitiveActions.map(row=>({...row,actor:userMap.get(row.createdByUserId)??null,student:studentMap.get(row.studentId)??null,group:groupMap.get(row.groupId)??null}));
  const grossCollectionsMinor=collections.reduce((sum,row)=>sum+row.amountMinor,0),reversalsMinor=reversals.reduce((sum,row)=>sum+row.amountMinor,0),netCashMinor=grossCollectionsMinor-reversalsMinor;
  res.json({data:{shift:{...shift,settledByUser:shift.cashSettledByUserId?(userMap.get(shift.cashSettledByUserId)??null):null},summary:{grossCollectionsMinor,reversalsMinor,netCashMinor,collectionCount:collections.length,reversalCount:reversals.length,expectedCashMinor:shift.expectedCashMinor,countedCashMinor:shift.countedCashMinor,cashDifferenceMinor:shift.cashDifferenceMinor,cashSettledAt:shift.cashSettledAt},collections:collectionRows,reversals:reversalRows,transactions:transactionRows,sensitiveActions:actionRows}});
});

operationalContextRouter.post("/auth/shifts/current/close",async(req,res)=>{
  const auth=req.auth!,body=z.object({countedCashMinor:z.number().int().min(0),note:z.string().trim().max(500).optional()}).parse(req.body),prisma=getPrisma();
  const current=await prisma.workShift.findFirst({where:{userId:auth.user.id,status:"OPEN"},orderBy:{openedAt:"desc"}});
  if(!current)throw notFound("OPEN_SHIFT_NOT_FOUND","لا يوجد شيفت مفتوح لإغلاقه");
  const [collections,reversals]=await Promise.all([
    prisma.payment.aggregate({where:{shiftId:current.id},_sum:{amountMinor:true}}),
    prisma.payment.aggregate({where:{reversalShiftId:current.id,status:"REVERSED"},_sum:{amountMinor:true}})
  ]);
  const grossCollectionsMinor=collections._sum.amountMinor??0,reversalsMinor=reversals._sum.amountMinor??0,expectedCashMinor=grossCollectionsMinor-reversalsMinor,cashDifferenceMinor=body.countedCashMinor-expectedCashMinor;
  if(cashDifferenceMinor!==0&&(body.note?.trim().length??0)<3)throw conflict("SHIFT_CASH_DIFFERENCE_REASON_REQUIRED","اكتب سبب فرق النقدية قبل إغلاق الشيفت");
  const closedAt=new Date();
  const updated=await prisma.workShift.update({where:{id:current.id},data:{status:"CLOSED",closedAt,closeReason:"USER_CLOSED",expectedCashMinor,countedCashMinor:body.countedCashMinor,cashDifferenceMinor,cashSettledAt:closedAt,cashSettledByUserId:auth.user.id,cashSettlementNote:body.note?.trim()||null}});
  await audit(auth.user.id,"SHIFT_CASH_SETTLED","WORK_SHIFT",current.id,current.placeId,{grossCollectionsMinor,reversalsMinor,expectedCashMinor,countedCashMinor:body.countedCashMinor,cashDifferenceMinor,note:body.note?.trim()||null});
  res.json({data:{shift:updated,summary:{grossCollectionsMinor,reversalsMinor,netCashMinor:expectedCashMinor,expectedCashMinor,countedCashMinor:body.countedCashMinor,cashDifferenceMinor}}});
});
