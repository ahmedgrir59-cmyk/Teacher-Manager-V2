import { addDateDays, localDateTimeToUtc } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { loadStudentFinancePosition } from "../finance/finance-service.js";

const dateOnlyUtc=(value:string)=>new Date(`${value}T00:00:00.000Z`);
export async function buildStudentReport(studentId:string,period?:{from?:string;to?:string}){
  const prisma=getPrisma();const student=await prisma.student.findUnique({where:{id:studentId},include:{place:true,memberships:{where:{leftAt:null},include:{group:true}}}});if(!student)return null;
  const attendanceRange:any={};
  const assessmentRange:any={};
  if(period?.from){attendanceRange.gte=localDateTimeToUtc(period.from,0);assessmentRange.gte=dateOnlyUtc(period.from);}
  if(period?.to){const after=addDateDays(period.to,1);attendanceRange.lt=localDateTimeToUtc(after,0);assessmentRange.lt=dateOnlyUtc(after);}
  const hasPeriod=Boolean(period?.from||period?.to);
  const [attendance,grades,finance]=await Promise.all([
    prisma.attendanceRecord.findMany({where:{studentId,voidedAt:null,...(hasPeriod?{session:{scheduledStart:attendanceRange}}:{})},include:{session:{include:{group:true}}},orderBy:{occurredAt:"desc"},take:300}),
    prisma.gradeRecord.findMany({where:{studentId,...(hasPeriod?{assessment:{assessmentDate:assessmentRange}}:{})},include:{assessment:{include:{group:true}}},orderBy:{createdAt:"desc"},take:300}),
    loadStudentFinancePosition(studentId)
  ]);
  const gradePercentages=grades.filter((g:any)=>g.assessment.maxScore>0).map((g:any)=>g.score/g.assessment.maxScore*100);
  return {generatedAt:new Date().toISOString(),period:{from:period?.from??null,to:period?.to??null},student:{id:student.id,studentCode:student.studentCode,fullName:student.fullName,place:{id:student.place.id,name:student.place.name},guardianName:student.guardianName,guardianPhone:student.guardianPhone,guardianEmail:student.guardianEmail,serviceStatus:student.serviceStatus,groups:student.memberships.map((m:any)=>({id:m.group.id,name:m.group.name}))},attendance:{presentCount:attendance.filter((a:any)=>a.status==="PRESENT").length,lateCount:attendance.filter((a:any)=>a.status==="LATE").length,absentCount:attendance.filter((a:any)=>a.status==="ABSENT").length,exceptionalCount:attendance.filter((a:any)=>a.exceptional).length,totalRecorded:attendance.length,items:attendance.slice(0,50).map((a:any)=>({id:a.id,status:a.status,exceptional:a.exceptional,occurredAt:a.occurredAt,sessionId:a.sessionId,groupName:a.session.group.name,title:a.session.title}))},academics:{assessmentCount:grades.length,averagePercent:gradePercentages.length?Math.round(gradePercentages.reduce((s:number,x:number)=>s+x,0)/gradePercentages.length*100)/100:null,items:grades.slice(0,50).map((g:any)=>({id:g.id,assessmentId:g.assessmentId,title:g.assessment.title,groupName:g.assessment.group.name,score:g.score,maxScore:g.assessment.maxScore,assessmentDate:g.assessment.assessmentDate}))},finance:{summary:finance.summary,openCharges:finance.charges.filter((c:any)=>c.remainingMinor>0).slice(0,100).map((c:any)=>({id:c.id,description:c.description,dueDate:c.dueDate,graceDeadline:c.graceDeadline,grossMinor:c.grossMinor,remainingMinor:c.remainingMinor,currency:c.currency})),recentPayments:finance.payments.slice(-50).reverse().map((p:any)=>({id:p.id,receiptNumber:p.receiptNumber,amountMinor:p.amountMinor,status:p.status,occurredAt:p.occurredAt}))}};
}

export function renderGuardianStudentReport(report:any){
  const a=report.attendance,g=report.academics,f=report.finance.summary,s=report.student;
  const grade=g.averagePercent===null?"لا توجد درجات":`${g.averagePercent}%`;
  return `تقرير الطالب: ${s.fullName}\nكود الطالب: ${s.studentCode}\nالحضور المسجل: ${a.totalRecorded} (حاضر ${a.presentCount}، متأخر ${a.lateCount}، غائب ${a.absentCount??0})\nمتوسط الدرجات: ${grade}\nالمتبقي الحالي: ${(f.outstandingMinor/100).toFixed(2)} جنيه\nالمتأخرات الحالية: ${(f.arrearsMinor/100).toFixed(2)} جنيه`;
}
