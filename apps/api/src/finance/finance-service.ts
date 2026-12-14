import { createHash, randomUUID } from "node:crypto";
import { allocateOldestFirst, chargeGrossMinor, classifyStudentFinancialStatus, KeyedSerialExecutor, localInfo, type StudentFinancialStatus } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";

export const financeRequestHash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const dateOnly=(d:Date)=>d.toISOString().slice(0,10);
export const billingPlanSnapshot=(plan:any)=>({
  id:String(plan.id),
  code:String(plan.code??""),
  name:String(plan.name??""),
  type:String(plan.type),
  amountMinor:Number(plan.amountMinor),
  currency:String(plan.currency??"EGP"),
  intervalMonths:plan.intervalMonths??null,
  anchorDate:plan.anchorDate?dateOnly(new Date(plan.anchorDate)):null,
  firstDueDate:plan.firstDueDate?dateOnly(new Date(plan.firstDueDate)):null,
  monthlyDueDay:plan.monthlyDueDay??null,
  gracePeriodDays:Number(plan.gracePeriodDays??0),
  termStart:plan.termStart?dateOnly(new Date(plan.termStart)):null,
  termEnd:plan.termEnd?dateOnly(new Date(plan.termEnd)):null,
  yearlyRenewalMonth:plan.yearlyRenewalMonth??null,
  yearlyRenewalDay:plan.yearlyRenewalDay??null,
  customSchedule:JSON.parse(plan.customScheduleJson??"[]"),
  chargeOnPresence:plan.chargeOnPresence!==false,
  chargeExceptionalAttendance:Boolean(plan.chargeExceptionalAttendance)
});
const chargeSerial=new KeyedSerialExecutor();

export async function nextReceiptNumber(tx:any){
  const row=await tx.receiptSequence.upsert({where:{id:"MAIN"},create:{id:"MAIN",currentValue:1},update:{currentValue:{increment:1}}});
  return `RCP-${String(row.currentValue).padStart(8,"0")}`;
}

export async function appendFinanceTransaction(tx:any,input:{studentId:string;placeId:string;shiftId?:string|null;createdByUserId:string;transactionType:"CHARGE"|"ADJUSTMENT"|"PAYMENT"|"REVERSAL";referenceType:string;referenceId:string;amountMinor:number;currency?:string;metadata?:unknown;occurredAt?:Date}){
  return tx.financeTransaction.create({data:{id:randomUUID(),studentId:input.studentId,placeId:input.placeId,shiftId:input.shiftId??null,createdByUserId:input.createdByUserId,transactionType:input.transactionType,referenceType:input.referenceType,referenceId:input.referenceId,amountMinor:input.amountMinor,currency:input.currency??"EGP",metadataJson:JSON.stringify(input.metadata??{}),occurredAt:input.occurredAt??new Date()}});
}

export async function loadStudentFinancePosition(studentId:string, executor:any=getPrisma()){
  const charges=await executor.billingCharge.findMany({where:{studentId},include:{adjustments:true,allocations:{include:{payment:true}}},orderBy:[{dueDate:"asc"},{createdAt:"asc"}]});
  const payments=await executor.payment.findMany({where:{studentId},include:{allocations:true},orderBy:[{occurredAt:"asc"},{createdAt:"asc"}]});
  const projected=charges.map((charge:any)=>{
    const adjustmentMinor=charge.adjustments.reduce((s:number,x:any)=>s+x.amountMinor,0);
    const grossMinor=charge.status==="CANCELLED"?0:chargeGrossMinor({amountMinor:charge.amountMinor,adjustmentMinor});
    const allocatedMinor=charge.allocations.filter((a:any)=>a.status==="ACTIVE"&&a.payment.status==="POSTED").reduce((s:number,x:any)=>s+x.amountMinor,0);
    return {...charge,adjustmentMinor,grossMinor,allocatedMinor,remainingMinor:Math.max(0,grossMinor-allocatedMinor)};
  });
  const postedPayments=payments.filter((p:any)=>p.status==="POSTED");
  const paidMinor=postedPayments.reduce((s:number,p:any)=>s+p.amountMinor,0);
  const allocatedMinor=postedPayments.reduce((s:number,p:any)=>s+p.allocations.filter((a:any)=>a.status==="ACTIVE").reduce((q:number,a:any)=>q+a.amountMinor,0),0);
  const outstandingMinor=projected.reduce((s:number,c:any)=>s+c.remainingMinor,0);
  const todayLocal=localInfo(new Date()).dateKey;
  const arrearsMinor=projected.filter((c:any)=>c.status!=="CANCELLED"&&dateOnly(c.graceDeadline)<todayLocal).reduce((s:number,c:any)=>s+c.remainingMinor,0);
  return {charges:projected,payments,summary:{outstandingMinor,arrearsMinor,paidMinor,unappliedCreditMinor:Math.max(0,paidMinor-allocatedMinor)}};
}

export async function loadStudentFinanceDetail(studentId:string, executor:any=getPrisma()){
  const position=await loadStudentFinancePosition(studentId,executor);
  const [transactions,sensitiveActions]=await Promise.all([
    executor.financeTransaction.findMany({where:{studentId},orderBy:[{occurredAt:"asc"},{createdAt:"asc"}]}),
    executor.financeActionEvent.findMany({where:{studentId},orderBy:[{occurredAt:"asc"},{createdAt:"asc"}]})
  ]);
  const parseMetadata=(value:string)=>{try{return JSON.parse(value||"{}")}catch{return {}}};
  const parsedTransactions=transactions.map((row:any)=>({...row,metadata:parseMetadata(row.metadataJson)}));
  const groupIds=new Set<string>(),userIds=new Set<string>(),shiftIds=new Set<string>();
  for(const charge of position.charges){if(charge.groupId)groupIds.add(charge.groupId);for(const adjustment of charge.adjustments??[])if(adjustment.createdByUserId)userIds.add(adjustment.createdByUserId);}
  for(const payment of position.payments){if(payment.createdByUserId)userIds.add(payment.createdByUserId);if(payment.reversedByUserId)userIds.add(payment.reversedByUserId);if(payment.shiftId)shiftIds.add(payment.shiftId);if(payment.reversalShiftId)shiftIds.add(payment.reversalShiftId);}
  for(const row of parsedTransactions){if(row.createdByUserId)userIds.add(row.createdByUserId);if(row.shiftId)shiftIds.add(row.shiftId);if(row.metadata?.groupId)groupIds.add(String(row.metadata.groupId));}
  for(const row of sensitiveActions){if(row.createdByUserId)userIds.add(row.createdByUserId);if(row.shiftId)shiftIds.add(row.shiftId);if(row.groupId)groupIds.add(row.groupId);}
  const [users,shifts,groups]=await Promise.all([
    userIds.size?executor.user.findMany({where:{id:{in:[...userIds]}},select:{id:true,displayName:true,email:true,role:true}}):[],
    shiftIds.size?executor.workShift.findMany({where:{id:{in:[...shiftIds]}},include:{place:true,user:{select:{id:true,displayName:true,email:true,role:true}}}}):[],
    groupIds.size?executor.studyGroup.findMany({where:{id:{in:[...groupIds]}},select:{id:true,name:true,gradeLevel:true,placeId:true}}):[]
  ]);
  const userMap=new Map<string,any>(users.map((row:any)=>[row.id,row])),shiftMap=new Map<string,any>(shifts.map((row:any)=>[row.id,row])),groupMap=new Map<string,any>(groups.map((row:any)=>[row.id,row]));
  const detailedCharges=position.charges.map((charge:any)=>({...charge,group:charge.groupId?(groupMap.get(charge.groupId)??null):null,adjustments:(charge.adjustments??[]).map((adjustment:any)=>{const tx=parsedTransactions.find((row:any)=>row.referenceType==="CHARGE_ADJUSTMENT"&&row.referenceId===adjustment.id);return {...adjustment,actor:userMap.get(adjustment.createdByUserId)??null,shift:tx?.shiftId?(shiftMap.get(tx.shiftId)??null):null};})}));
  const chargeMap=new Map<string,any>(detailedCharges.map((row:any)=>[row.id,row]));
  const paymentRows=position.payments.map((payment:any)=>{const activeAllocations=(payment.allocations??[]).filter((row:any)=>row.status==="ACTIVE"),allocatedMinor=activeAllocations.reduce((sum:number,row:any)=>sum+Number(row.amountMinor??0),0);return {...payment,collector:userMap.get(payment.createdByUserId)??null,reversedByUser:payment.reversedByUserId?(userMap.get(payment.reversedByUserId)??null):null,shift:shiftMap.get(payment.shiftId)??null,reversalShift:payment.reversalShiftId?(shiftMap.get(payment.reversalShiftId)??null):null,place:(shiftMap.get(payment.shiftId) as any)?.place??null,allocatedMinor,unappliedMinor:Math.max(0,Number(payment.amountMinor??0)-allocatedMinor),allocations:(payment.allocations??[]).map((allocation:any)=>{const charge=chargeMap.get(allocation.chargeId) as any;return {...allocation,charge:charge?{id:charge.id,groupId:charge.groupId,description:charge.description,periodKey:charge.periodKey,periodLabel:charge.periodLabel,dueDate:charge.dueDate,group:charge.group??null}:null};})};});
  const transactionRows=parsedTransactions.map((row:any)=>{const chargeId=row.referenceType==="BILLING_CHARGE_CANCEL"?row.referenceId:String(row.metadata?.chargeId??""),charge=chargeId?(chargeMap.get(chargeId) as any):null;return {...row,actor:userMap.get(row.createdByUserId)??null,shift:row.shiftId?(shiftMap.get(row.shiftId)??null):null,charge:charge?{id:charge.id,groupId:charge.groupId,description:charge.description,periodKey:charge.periodKey,periodLabel:charge.periodLabel,group:charge.group??null}:null};});
  const actionRows=sensitiveActions.map((row:any)=>({...row,actor:userMap.get(row.createdByUserId)??null,shift:shiftMap.get(row.shiftId)??null,group:groupMap.get(row.groupId)??null}));
  return {...position,charges:detailedCharges,payments:paymentRows,transactions:transactionRows,sensitiveActions:actionRows};
}


const financialDashboardStatuses:StudentFinancialStatus[]=["PAID","PARTIALLY_PAID","UNPAID","OVERDUE"];

export async function loadPlaceFinancialDashboard(
  placeId:string,
  options:{previewLimit?:number;status?:StudentFinancialStatus;limit?:number;offset?:number}={},
  executor:any=getPrisma(),
){
  const previewLimit=Math.min(10,Math.max(1,options.previewLimit??4));
  const limit=Math.min(100,Math.max(1,options.limit??25));
  const offset=Math.max(0,options.offset??0);
  const todayLocal=localInfo(new Date()).dateKey;
  const students=await executor.student.findMany({
    where:{placeId,status:"ACTIVE"},
    include:{billingCharges:{include:{adjustments:true,allocations:{include:{payment:true}}}}},
    orderBy:{fullName:"asc"}
  });
  const rows=students.map((student:any)=>{
    let grossMinor=0,allocatedMinor=0,outstandingMinor=0,arrearsMinor=0;
    for(const charge of student.billingCharges){
      if(charge.status==="CANCELLED")continue;
      const adjustmentMinor=charge.adjustments.reduce((sum:number,row:any)=>sum+row.amountMinor,0);
      const gross=chargeGrossMinor({amountMinor:charge.amountMinor,adjustmentMinor});
      const allocated=charge.allocations.filter((row:any)=>row.status==="ACTIVE"&&row.payment.status==="POSTED").reduce((sum:number,row:any)=>sum+row.amountMinor,0);
      const remaining=Math.max(0,gross-allocated);
      grossMinor+=gross;
      allocatedMinor+=Math.min(gross,Math.max(0,allocated));
      outstandingMinor+=remaining;
      if(remaining>0&&dateOnly(charge.graceDeadline)<todayLocal)arrearsMinor+=remaining;
    }
    const status=classifyStudentFinancialStatus({grossMinor,allocatedMinor,outstandingMinor,arrearsMinor});
    return {id:student.id,studentCode:student.studentCode,fullName:student.fullName,placeId:student.placeId,status,grossMinor,allocatedMinor,outstandingMinor,arrearsMinor};
  });
  const classified=rows.filter((row:any):row is any=>row.status!==null);
  const sortRows=(items:any[])=>[...items].sort((left,right)=>{
    const leftAmount=left.status==="PAID"?left.grossMinor:left.status==="OVERDUE"?left.arrearsMinor:left.outstandingMinor;
    const rightAmount=right.status==="PAID"?right.grossMinor:right.status==="OVERDUE"?right.arrearsMinor:right.outstandingMinor;
    return rightAmount-leftAmount||String(left.fullName).localeCompare(String(right.fullName),"ar");
  });
  const byStatus=Object.fromEntries(financialDashboardStatuses.map(status=>[status,sortRows(classified.filter((row:any)=>row.status===status))])) as Record<StudentFinancialStatus,any[]>;
  const summary=Object.fromEntries(financialDashboardStatuses.map(status=>{
    const items=byStatus[status];
    return [status,{
      count:items.length,
      grossMinor:items.reduce((sum,row)=>sum+row.grossMinor,0),
      allocatedMinor:items.reduce((sum,row)=>sum+row.allocatedMinor,0),
      outstandingMinor:items.reduce((sum,row)=>sum+row.outstandingMinor,0),
      arrearsMinor:items.reduce((sum,row)=>sum+row.arrearsMinor,0)
    }];
  })) as Record<StudentFinancialStatus,any>;
  const preview=Object.fromEntries(financialDashboardStatuses.map(status=>[status,byStatus[status].slice(0,previewLimit)])) as Record<StudentFinancialStatus,any[]>;
  const filtered=options.status?{status:options.status,total:byStatus[options.status].length,offset,limit,rows:byStatus[options.status].slice(offset,offset+limit)}:null;
  return {
    generatedAt:new Date().toISOString(),
    placeId,
    totalActiveStudents:rows.length,
    classifiedStudents:classified.length,
    noDuesCount:rows.length-classified.length,
    totalOutstandingMinor:classified.reduce((sum:number,row:any)=>sum+row.outstandingMinor,0),
    totalArrearsMinor:classified.reduce((sum:number,row:any)=>sum+row.arrearsMinor,0),
    summary,
    preview,
    filtered
  };
}

export async function allocatePaymentToGroupCharges(tx:any,paymentId:string,studentId:string,groupId:string){
  const payment=await tx.payment.findUnique({where:{id:paymentId},include:{allocations:true}});
  if(!payment||payment.studentId!==studentId||payment.status!=="POSTED")return {allocatedMinor:0,remainingPaymentMinor:0};
  const alreadyAllocated=payment.allocations.filter((a:any)=>a.status==="ACTIVE").reduce((sum:number,a:any)=>sum+Number(a.amountMinor??0),0);
  let available=Math.max(0,Number(payment.amountMinor)-alreadyAllocated);
  if(available<=0)return {allocatedMinor:0,remainingPaymentMinor:0};
  const charges=await tx.billingCharge.findMany({
    where:{studentId,groupId,status:{not:"CANCELLED"}},
    include:{adjustments:true,allocations:{where:{status:"ACTIVE"}}},
    orderBy:[{dueDate:"asc"},{createdAt:"asc"}]
  });
  let allocatedMinor=0;
  for(const charge of charges){
    const gross=Math.max(0,Number(charge.amountMinor)+charge.adjustments.reduce((sum:number,row:any)=>sum+Number(row.amountMinor??0),0));
    const allocated=charge.allocations.reduce((sum:number,row:any)=>sum+Number(row.amountMinor??0),0);
    const remaining=Math.max(0,gross-allocated);
    if(remaining<=0)continue;
    const amount=Math.min(available,remaining);
    if(amount<=0)break;
    const existing=await tx.paymentAllocation.findUnique({where:{paymentId_chargeId:{paymentId:payment.id,chargeId:charge.id}}});
    if(existing&&existing.status==="VOID")await tx.paymentAllocation.update({where:{id:existing.id},data:{status:"ACTIVE",voidedAt:null,voidReason:null,amountMinor:amount}});
    else if(existing)await tx.paymentAllocation.update({where:{id:existing.id},data:{amountMinor:{increment:amount}}});
    else await tx.paymentAllocation.create({data:{id:randomUUID(),paymentId:payment.id,chargeId:charge.id,amountMinor:amount}});
    available-=amount;allocatedMinor+=amount;
    if(available<=0)break;
  }
  return {allocatedMinor,remainingPaymentMinor:available};
}

export async function allocateStudentCredit(tx:any,studentId:string){
  const position=await loadStudentFinancePosition(studentId,tx);
  const chargeState=position.charges.filter((c:any)=>c.status!=="CANCELLED").map((c:any)=>({id:c.id,amountMinor:c.amountMinor,adjustmentMinor:c.adjustmentMinor,allocatedMinor:c.allocatedMinor,dueDate:c.dueDate,status:c.status}));
  for(const payment of position.payments.filter((p:any)=>p.status==="POSTED")){
    const activeAlloc=payment.allocations.filter((a:any)=>a.status==="ACTIVE").reduce((s:number,a:any)=>s+a.amountMinor,0); let available=payment.amountMinor-activeAlloc; if(available<=0)continue;
    const decisions=allocateOldestFirst(available,chargeState);
    for(const decision of decisions){
      const existing=await tx.paymentAllocation.findUnique({where:{paymentId_chargeId:{paymentId:payment.id,chargeId:decision.chargeId}}});
      if(existing&&existing.status==="VOID") await tx.paymentAllocation.update({where:{id:existing.id},data:{status:"ACTIVE",voidedAt:null,voidReason:null,amountMinor:decision.amountMinor}});
      else if(existing) await tx.paymentAllocation.update({where:{id:existing.id},data:{amountMinor:{increment:decision.amountMinor}}});
      else await tx.paymentAllocation.create({data:{id:randomUUID(),paymentId:payment.id,chargeId:decision.chargeId,amountMinor:decision.amountMinor}});
      const target=chargeState.find((c:any)=>c.id===decision.chargeId); if(target)target.allocatedMinor=(target.allocatedMinor??0)+decision.amountMinor;
      available-=decision.amountMinor; if(available<=0)break;
    }
  }
}

export async function createCharge(input:{studentId:string;placeId:string;createdByUserId:string;enrollmentId?:string|null;sourceSessionId?:string|null;groupId?:string|null;groupBillingPolicyId?:string|null;groupFeeOverrideId?:string|null;sourceType:string;sourceKey:string;periodKey?:string|null;periodLabel?:string|null;description:string;amountMinor:number;currency?:string;dueDate:Date;graceDeadline?:Date;reopenCancelledReasonPrefix?:string}){
  return chargeSerial.run(`charge:${input.sourceKey}`,async()=>{
    const prisma=getPrisma();
    const existing=await prisma.billingCharge.findUnique({where:{sourceKey:input.sourceKey},include:{adjustments:true}});
    if(existing){
      if(input.reopenCancelledReasonPrefix&&existing.status==="CANCELLED"&&existing.cancelReason?.startsWith(input.reopenCancelledReasonPrefix)){
        const reopened=await prisma.$transaction(async(tx:any)=>{const row=await tx.billingCharge.update({where:{id:existing.id},data:{status:"OPEN",cancelledAt:null,cancelReason:null}});const gross=chargeGrossMinor({amountMinor:existing.amountMinor,adjustmentMinor:existing.adjustments.reduce((sum:number,a:any)=>sum+a.amountMinor,0)});if(gross>0)await appendFinanceTransaction(tx,{studentId:existing.studentId,placeId:input.placeId,createdByUserId:input.createdByUserId,transactionType:"CHARGE",referenceType:"BILLING_CHARGE_REOPEN",referenceId:existing.id,amountMinor:gross,currency:existing.currency,metadata:{sourceKey:input.sourceKey}});await allocateStudentCredit(tx,existing.studentId);return row;});return {charge:reopened,duplicate:false,reopened:true};
      }
      return {charge:existing,duplicate:true,reopened:false};
    }
    return prisma.$transaction(async(tx:any)=>{
      const replay=await tx.billingCharge.findUnique({where:{sourceKey:input.sourceKey}}); if(replay)return {charge:replay,duplicate:true,reopened:false};
      const charge=await tx.billingCharge.create({data:{id:randomUUID(),studentId:input.studentId,enrollmentId:input.enrollmentId??null,sourceSessionId:input.sourceSessionId??null,groupId:input.groupId??null,groupBillingPolicyId:input.groupBillingPolicyId??null,groupFeeOverrideId:input.groupFeeOverrideId??null,sourceType:input.sourceType,sourceKey:input.sourceKey,periodKey:input.periodKey??null,periodLabel:input.periodLabel??null,description:input.description,amountMinor:input.amountMinor,currency:input.currency??"EGP",dueDate:input.dueDate,graceDeadline:input.graceDeadline??input.dueDate}});
      await appendFinanceTransaction(tx,{studentId:input.studentId,placeId:input.placeId,createdByUserId:input.createdByUserId,transactionType:"CHARGE",referenceType:"BILLING_CHARGE",referenceId:charge.id,amountMinor:input.amountMinor,currency:charge.currency});
      await allocateStudentCredit(tx,input.studentId); return {charge,duplicate:false,reopened:false};
    });
  });
}

export async function adjustCharge(chargeId:string,amountMinor:number,reason:string,actorId:string,shiftId:string|null=null){
  const prisma=getPrisma();
  return chargeSerial.run(`charge-adjust:${chargeId}`,()=>prisma.$transaction(async(tx:any)=>{
    const charge=await tx.billingCharge.findUnique({where:{id:chargeId},include:{student:true,adjustments:true}});if(!charge)return null;if(charge.status==="CANCELLED")throw new Error("CHARGE_CANCELLED");
    const gross=chargeGrossMinor({amountMinor:charge.amountMinor,adjustmentMinor:charge.adjustments.reduce((sum:number,row:any)=>sum+row.amountMinor,0)});if(gross+amountMinor<0)throw new Error("CHARGE_ADJUSTMENT_BELOW_ZERO");
    const row=await tx.chargeAdjustment.create({data:{id:randomUUID(),chargeId,amountMinor,reason,createdByUserId:actorId}});
    await appendFinanceTransaction(tx,{studentId:charge.studentId,placeId:charge.student.placeId,shiftId,createdByUserId:actorId,transactionType:"ADJUSTMENT",referenceType:"CHARGE_ADJUSTMENT",referenceId:row.id,amountMinor,metadata:{chargeId,groupId:charge.groupId??null,description:charge.description,periodKey:charge.periodKey,periodLabel:charge.periodLabel,reason,beforeGrossMinor:gross,afterGrossMinor:gross+amountMinor}});await allocateStudentCredit(tx,charge.studentId);return row;
  }));
}

export async function cancelCharge(chargeId:string,reason:string,actorId:string,shiftId:string|null=null){
  const prisma=getPrisma();
  return prisma.$transaction(async(tx:any)=>{
    const charge=await tx.billingCharge.findUnique({where:{id:chargeId},include:{student:true,allocations:true,adjustments:true}}); if(!charge)return null; if(charge.status==="CANCELLED")return charge;
    await tx.paymentAllocation.updateMany({where:{chargeId,status:"ACTIVE"},data:{status:"VOID",voidedAt:new Date(),voidReason:`CHARGE_CANCELLED:${reason}`}});
    const updated=await tx.billingCharge.update({where:{id:chargeId},data:{status:"CANCELLED",cancelledAt:new Date(),cancelReason:reason}});
    const gross=chargeGrossMinor({amountMinor:charge.amountMinor,adjustmentMinor:charge.adjustments.reduce((sum:number,row:any)=>sum+row.amountMinor,0)});if(gross>0)await appendFinanceTransaction(tx,{studentId:charge.studentId,placeId:charge.student.placeId,shiftId,createdByUserId:actorId,transactionType:"ADJUSTMENT",referenceType:"BILLING_CHARGE_CANCEL",referenceId:charge.id,amountMinor:-gross,metadata:{chargeId:charge.id,groupId:charge.groupId??null,description:charge.description,periodKey:charge.periodKey,periodLabel:charge.periodLabel,reason,beforeGrossMinor:gross,afterGrossMinor:0}});
    await allocateStudentCredit(tx,charge.studentId); return updated;
  });
}

export async function cancelPerSessionChargesForAttendance(input:{attendanceRecordId:string;studentId:string;sessionId:string;actorId:string;reason:string}){
  const prisma=getPrisma();const candidates=await prisma.billingCharge.findMany({where:{studentId:input.studentId,sourceSessionId:input.sessionId,sourceType:"PER_SESSION",status:"OPEN"}});let cancelled=0;for(const charge of candidates){if(!charge.sourceKey.endsWith(`:${input.attendanceRecordId}`))continue;await cancelCharge(charge.id,`ATTENDANCE_VOID:${input.attendanceRecordId}:${input.reason}`,input.actorId);cancelled++;}return cancelled;
}
