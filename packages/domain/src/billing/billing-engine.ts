import { addAnchoredMonths, addDays, compareDate, dateKey, parseDateOnly, startOfWeek, yearlyDate, type BillingPlanType } from "./billing-dates.js";

export type BillingPeriod = { key:string; label:string; dueDate:string; startDate:string; endDate:string; amountMinor:number };
export type BillingPlanSchedule = {
  name:string; type:BillingPlanType; amountMinor:number; intervalMonths?:number|null; anchorDate?:string|null; firstDueDate?:string|null;
  monthlyDueDay?:number|null; yearlyRenewalMonth?:number|null; yearlyRenewalDay?:number|null; termStart?:string|null; termEnd?:string|null;
  customSchedule?:Array<{key:string;label?:string;dueDate:string;amountMinor?:number}>;
};

export function billingPeriodsForPlan(plan:BillingPlanSchedule,startDate:string,generationStartDate:string,endDate:string|null,asOf:string):BillingPeriod[]{
  if(plan.type==="PER_SESSION") return [];
  const lower=[parseDateOnly(startDate),parseDateOnly(generationStartDate)].sort(compareDate).at(-1)!;
  const upperCandidates=[parseDateOnly(asOf),...(endDate?[parseDateOnly(endDate)]:[])]; const upper=upperCandidates.sort(compareDate)[0]!;
  if(compareDate(lower,upper)>0)return[];
  const result:BillingPeriod[]=[];
  const add=(key:string,label:string,start:Date,end:Date,due:Date,amount=plan.amountMinor)=>{if(compareDate(due,lower)<0||compareDate(due,upper)>0)return;result.push({key,label,startDate:dateKey(start),endDate:dateKey(end),dueDate:dateKey(due),amountMinor:amount});};
  if(plan.type==="ONE_TIME"){
    const due=parseDateOnly(plan.firstDueDate??plan.anchorDate??startDate);add(`ONE:${dateKey(due)}`,plan.name,due,due,due);
  } else if(plan.type==="WEEKLY"){
    const anchor=parseDateOnly(plan.anchorDate??plan.firstDueDate??startDate);let due=startOfWeek(lower,anchor.getUTCDay());if(compareDate(due,lower)<0)due=addDays(due,7);while(compareDate(due,upper)<=0){add(`WEEK:${dateKey(due)}`,`Week ${dateKey(due)}`,due,addDays(due,6),due);due=addDays(due,7);}
  } else if(plan.type==="MONTHLY"||plan.type==="EVERY_N_MONTHS"){
    const anchor=parseDateOnly(plan.anchorDate??plan.firstDueDate??startDate);const interval=plan.type==="EVERY_N_MONTHS"?(plan.intervalMonths??1):1;const day=plan.monthlyDueDay??anchor.getUTCDate();
    for(let offset=0;offset<2400;offset+=interval){const due=addAnchoredMonths(anchor,offset,day);if(compareDate(due,upper)>0)break;const ym=`${due.getUTCFullYear()}-${String(due.getUTCMonth()+1).padStart(2,"0")}`;add(`${plan.type}:${ym}`,`${plan.name} ${ym}`,new Date(Date.UTC(due.getUTCFullYear(),due.getUTCMonth(),1)),new Date(Date.UTC(due.getUTCFullYear(),due.getUTCMonth()+interval,0)),due);}
  } else if(plan.type==="YEARLY"){
    const anchor=parseDateOnly(plan.anchorDate??plan.firstDueDate??startDate);const month=plan.yearlyRenewalMonth??anchor.getUTCMonth()+1;const day=plan.yearlyRenewalDay??anchor.getUTCDate();for(let year=lower.getUTCFullYear()-1;year<=upper.getUTCFullYear();year++){const due=yearlyDate(year,month,day);add(`YEAR:${year}`,`${plan.name} ${year}`,due,addDays(yearlyDate(year+1,month,day),-1),due);}
  } else if(plan.type==="TERM"){
    const due=parseDateOnly(plan.firstDueDate??plan.termStart??startDate);const start=parseDateOnly(plan.termStart??dateKey(due));const end=parseDateOnly(plan.termEnd??dateKey(due));add(`TERM:${dateKey(start)}`,plan.name,start,end,due);
  } else if(plan.type==="CUSTOM"){
    for(const entry of plan.customSchedule??[]){const due=parseDateOnly(entry.dueDate);add(`CUSTOM:${entry.key}`,entry.label??entry.key,due,due,due,entry.amountMinor??plan.amountMinor);}
  }
  return result;
}
