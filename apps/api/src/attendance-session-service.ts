import { randomUUID } from "node:crypto";
import { KeyedSerialExecutor } from "@teacher-manager/domain";
import { getPrisma } from "./db.js";
import { audit } from "./audit.js";
import { conflict, notFound } from "./http-error.js";
import { triggerAbsenceAutomation } from "./automations/communication-automation-service.js";

const closeSerial=new KeyedSerialExecutor();

export async function closeOpenAttendanceSession(input:{sessionId:string;actorId:string;reason:"USER_CLOSE"|"SWITCH_GROUP"}){
  return closeSerial.run(`attendance-close:${input.sessionId}`,async()=>{
    const prisma=getPrisma();
    const session=await prisma.scheduledSession.findUnique({where:{id:input.sessionId},include:{group:true}});
    if(!session)throw notFound("SESSION_NOT_FOUND","الحصة غير موجودة");
    if(session.status!=="OPEN"){
      if(session.status==="COMPLETED")throw conflict("SESSION_ALREADY_CLOSED","تم إنهاء هذه الحصة بالفعل");
      throw conflict("SESSION_NOT_OPEN","الحصة ليست مفتوحة الآن");
    }
    const periods=await prisma.groupMembershipPeriod.findMany({where:{groupId:session.groupId,enrolledAt:{lte:session.scheduledStart},OR:[{leftAt:null},{leftAt:{gt:session.scheduledStart}}]},include:{student:true}});
    const eligible=[...new Map(periods.map(p=>[p.studentId,p.student])).values()].filter(student=>student.serviceStatus==="ACTIVE"||student.serviceStatus==="GRACE");
    let absentCreated=0,alreadyRecorded=0;const absenceRecords:{id:string;studentId:string}[]=[];
    await prisma.$transaction(async tx=>{
      const fresh=await tx.scheduledSession.findUnique({where:{id:session.id}});if(!fresh)throw notFound("SESSION_NOT_FOUND","الحصة غير موجودة");
      if(fresh.status!=="OPEN"){
        if(fresh.status==="COMPLETED")throw conflict("SESSION_ALREADY_CLOSED","تم إنهاء هذه الحصة بالفعل");
        throw conflict("SESSION_NOT_OPEN","الحصة ليست مفتوحة الآن");
      }
      for(const student of eligible){
        const existing=await tx.attendanceRecord.findUnique({where:{sessionId_studentId:{sessionId:session.id,studentId:student.id}}});
        if(existing&&!existing.voidedAt){alreadyRecorded++;continue;}
        const record=existing
          ?await tx.attendanceRecord.update({where:{id:existing.id},data:{status:"ABSENT",source:"AUTO_CLOSE",exceptional:false,exceptionReason:null,idempotencyKey:null,occurredAt:new Date(),voidedAt:null,voidReason:null,version:{increment:1}}})
          :await tx.attendanceRecord.create({data:{id:randomUUID(),sessionId:session.id,studentId:student.id,status:"ABSENT",source:"AUTO_CLOSE",exceptional:false,occurredAt:new Date()}});
        absenceRecords.push({id:record.id,studentId:student.id});absentCreated++;
      }
      await tx.scheduledSession.update({where:{id:session.id},data:{status:"COMPLETED",version:{increment:1}}});
    });
    await audit(input.actorId,"ATTENDANCE_SESSION_CLOSED","GROUP",session.groupId,session.placeId,{sessionId:session.id,eligibleStudents:eligible.length,absentCreated,alreadyRecorded,reason:input.reason});
    const automationResults=await Promise.allSettled(absenceRecords.map(record=>triggerAbsenceAutomation({attendanceRecordId:record.id,studentId:record.studentId,sessionId:session.id,placeId:session.placeId,groupName:session.group.name,sessionDate:session.scheduledStart,actorId:input.actorId})));
    const automationFailed=automationResults.filter(result=>result.status==="rejected").length;if(automationFailed)console.warn("Absence communication automation failed",automationFailed);
    return {sessionId:session.id,completed:true,eligibleStudents:eligible.length,absentCreated,alreadyRecorded,reason:input.reason};
  });
}
