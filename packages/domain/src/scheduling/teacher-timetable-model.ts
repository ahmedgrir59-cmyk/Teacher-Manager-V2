export const timetableDaysAr = ["السبت", "الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة"];
export const timetableLifecycleLabels: Record<string, string> = {
  UPCOMING: "قادمة", READY_TO_START: "جاهزة للبدء", IN_PROGRESS: "جارية",
  SCHEDULED_END_PASSED_OPEN: "تجاوزت النهاية وما زالت مفتوحة", MANUALLY_ENDED: "انتهت يدويًا",
  CANCELLED: "ملغاة", POSTPONED: "مؤجلة", MAKEUP: "تعويضية"
};
export const padTimetableNumber = (value: number) => String(value).padStart(2, "0");
export const timetableDateKey = (date: Date) => `${date.getFullYear()}-${padTimetableNumber(date.getMonth()+1)}-${padTimetableNumber(date.getDate())}`;
export const timetableSaturdayOf = (source: Date) => { const d=new Date(source); d.setHours(0,0,0,0); d.setDate(d.getDate()-((d.getDay()+1)%7)); return d; };
export const timetableWeekDays = (week: Date) => Array.from({length:7},(_,i)=>{const d=new Date(week); d.setDate(d.getDate()+i); return d;});
export const timetableCardHeight = (durationMinutes: number) => Math.max(48,durationMinutes*0.8);
export const timetableQuery = (week: Date, placeId="") => { const q=new URLSearchParams({weekStart:timetableDateKey(week)}); if(placeId) q.set("placeId",placeId); return q; };
export const timetableCreateQuery = (day: Date, hour: number, placeId="", durationMinutes=90) => {
  const date=timetableDateKey(day), end=hour*60+durationMinutes, startTime=`${padTimetableNumber(hour)}:00`, endTime=`${padTimetableNumber(Math.floor(end/60)%24)}:${padTimetableNumber(end%60)}`;
  const q=new URLSearchParams({create:"1",date,day:String(day.getDay()),startTime,endTime,weekContext:timetableDateKey(timetableSaturdayOf(day)),placeId,weekday:String(day.getDay()),startsOn:date,time:startTime,durationMinutes:String(durationMinutes)});
  if(placeId) q.set("branchId",placeId); else q.delete("placeId"); return q;
};

export function assertValidScheduleRule(input: { weekday: number; localStartMinutes: number; durationMinutes: number; startsOn: Date; endsOn: Date }): void {
  if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) throw new Error("SCHEDULE_WEEKDAY_INVALID");
  if (!Number.isInteger(input.localStartMinutes) || input.localStartMinutes < 0 || input.localStartMinutes > 1439) throw new Error("SCHEDULE_START_INVALID");
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 15 || input.durationMinutes > 720) throw new Error("SCHEDULE_DURATION_INVALID");
  if (input.endsOn < input.startsOn) throw new Error("SCHEDULE_DATE_RANGE_INVALID");
  if (input.endsOn.getTime() - input.startsOn.getTime() > 370 * 86400000) throw new Error("SCHEDULE_RANGE_TOO_LONG");
}

export function minutesOverlap(startA:number,durationA:number,startB:number,durationB:number): boolean {
  return startA < startB + durationB && startB < startA + durationA;
}
