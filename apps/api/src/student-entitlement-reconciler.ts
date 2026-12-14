import { computeStudentServiceState } from "@teacher-manager/domain";
import type { LeasePayload } from "@teacher-manager/shared";
import { getPrisma } from "./db.js";
export async function reconcileStudentEntitlements(lease: LeasePayload): Promise<number> {
  const prisma=getPrisma(); const rows=await prisma.student.findMany({where:{serviceStatus:{not:"REVOKED"}},select:{id:true,serviceSlotOrdinal:true,serviceStatus:true}}); const updates=[];
  for(const row of rows){const next=row.serviceSlotOrdinal===null?"PENDING_PAYMENT":computeStudentServiceState(row.serviceSlotOrdinal,lease.paidStudentSlots,lease.graceStudentSlots);if(next!==row.serviceStatus)updates.push(prisma.student.updateMany({where:{id:row.id,serviceSlotOrdinal:row.serviceSlotOrdinal,serviceStatus:row.serviceStatus},data:{serviceStatus:next}}));}
  if(!updates.length) return 0; const results=await prisma.$transaction(updates); return results.reduce((sum,row)=>sum+row.count,0);
}
