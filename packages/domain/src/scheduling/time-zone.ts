export const DEFAULT_OPERATIONAL_TIME_ZONE="Africa/Cairo";
const weekdayMap:Record<string,number>={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6};
function parts(date:Date,timeZone=DEFAULT_OPERATIONAL_TIME_ZONE){const fmt=new Intl.DateTimeFormat("en-US",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",weekday:"short"});const out:Record<string,string>={};for(const p of fmt.formatToParts(date))if(p.type!=="literal")out[p.type]=p.value;return {year:Number(out.year),month:Number(out.month),day:Number(out.day),hour:Number(out.hour),minute:Number(out.minute),second:Number(out.second),weekday:weekdayMap[out.weekday??""]??0};}
const pad=(n:number)=>String(n).padStart(2,"0");
export function localInfo(date:Date,timeZone=DEFAULT_OPERATIONAL_TIME_ZONE){const p=parts(date,timeZone);return {dateKey:`${p.year}-${pad(p.month)}-${pad(p.day)}`,weekday:p.weekday,minutes:p.hour*60+p.minute,hour:p.hour,minute:p.minute};}
export function addDateDays(dateKey:string,days:number){const d=new Date(`${dateKey}T00:00:00.000Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
export function localDateTimeToUtc(dateKey:string,minutes:number,timeZone=DEFAULT_OPERATIONAL_TIME_ZONE){const [y,m,d]=dateKey.split("-").map(Number);const hh=Math.floor(minutes/60),mm=minutes%60;let guess=Date.UTC(y!,m!-1,d!,hh,mm,0,0);const desiredPseudo=Date.UTC(y!,m!-1,d!,hh,mm,0,0);for(let i=0;i<4;i++){const p=parts(new Date(guess),timeZone);const actualPseudo=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second,0);const delta=desiredPseudo-actualPseudo;if(Math.abs(delta)<1000)break;guess+=delta;}return new Date(guess);}
export function dateOnlyWeekday(dateKey:string){return new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();}

export function localDayBoundsUtc(dateKey:string,timeZone=DEFAULT_OPERATIONAL_TIME_ZONE){
  return {start:localDateTimeToUtc(dateKey,0,timeZone),end:localDateTimeToUtc(addDateDays(dateKey,1),0,timeZone)};
}
export function localMonthBoundsUtc(month:string,timeZone=DEFAULT_OPERATIONAL_TIME_ZONE){
  if(!/^\d{4}-\d{2}$/.test(month))throw new Error("INVALID_MONTH");
  const [year,monthNumber]=month.split("-").map(Number);
  if(!year||!monthNumber||monthNumber<1||monthNumber>12)throw new Error("INVALID_MONTH");
  const startKey=`${year}-${pad(monthNumber)}-01`;
  const nextMonth=monthNumber===12?`${year+1}-01-01`:`${year}-${pad(monthNumber+1)}-01`;
  return {start:localDateTimeToUtc(startKey,0,timeZone),end:localDateTimeToUtc(nextMonth,0,timeZone),startKey,endKey:nextMonth};
}
