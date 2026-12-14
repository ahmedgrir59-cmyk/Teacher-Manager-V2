export const communicationAutomationRuleTypes = ["ABSENCE","OVERDUE","PAYMENT_CONFIRMATION"] as const;
export type CommunicationAutomationRuleType = (typeof communicationAutomationRuleTypes)[number];

export const communicationAutomationChannels = ["WHATSAPP","SMS","EMAIL"] as const;
export type CommunicationAutomationChannel = (typeof communicationAutomationChannels)[number];

export const communicationAutomationRecipientTypes = ["GUARDIAN","STUDENT","BOTH"] as const;
export type CommunicationAutomationRecipientType = (typeof communicationAutomationRecipientTypes)[number];

export type AutomationTemplateVariables = Record<string,string|number|null|undefined>;

export const defaultAutomationRuleTemplates:Record<CommunicationAutomationRuleType,{name:string;title:string;body:string}> = {
  ABSENCE:{
    name:"تنبيه الغياب",
    title:"غياب {{studentName}}",
    body:"نحيطكم علمًا بغياب {{studentName}} عن مجموعة {{groupName}} في حصة {{sessionDate}}."
  },
  OVERDUE:{
    name:"تنبيه تأخر السداد",
    title:"تنبيه مستحقات {{studentName}}",
    body:"يوجد على {{studentName}} مبلغ متأخر قدره {{overdueAmount}} ج.م، وإجمالي متبقٍ {{outstandingAmount}} ج.م."
  },
  PAYMENT_CONFIRMATION:{
    name:"تأكيد السداد",
    title:"تأكيد سداد {{studentName}}",
    body:"تم تسجيل سداد بقيمة {{amount}} ج.م للطالب {{studentName}}. رقم الإيصال: {{receiptNumber}}. المتبقي: {{outstandingAmount}} ج.م."
  }
};

export function renderAutomationTemplate(template:string,variables:AutomationTemplateVariables){
  return template.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g,(_match,key:string)=>{
    const value=variables[key];
    return value===null||value===undefined?"":String(value);
  });
}

export function normalizeAutomationRouting(
  rows:Array<{channel:CommunicationAutomationChannel;priority:number;enabled?:boolean}>
){
  const enabled=rows.filter(row=>row.enabled!==false).map(row=>({...row,enabled:true}));
  const channels=new Set(enabled.map(row=>row.channel));
  const priorities=new Set(enabled.map(row=>row.priority));
  if(channels.size!==enabled.length)throw new Error("AUTOMATION_CHANNEL_DUPLICATE");
  if(priorities.size!==enabled.length)throw new Error("AUTOMATION_PRIORITY_DUPLICATE");
  if(enabled.some(row=>!Number.isInteger(row.priority)||row.priority<1))throw new Error("AUTOMATION_PRIORITY_INVALID");
  return [...enabled].sort((a,b)=>a.priority-b.priority||a.channel.localeCompare(b.channel));
}

export function automationMoney(minor:number){
  return (Math.max(0,Math.trunc(minor))/100).toFixed(2);
}
