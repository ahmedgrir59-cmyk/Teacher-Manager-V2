import { useEffect, useRef, useState } from "react";

import { api } from "../api.js";

import { usePlaceScopedApi } from "../active-place/usePlaceScopedApi.js";



type AnyRow=Record<string,any>;

type Access={role:"OWNER"|"ASSISTANT";permissions:string[];features:Record<string,boolean>};

export type GroupSheetView="all"|"attendance"|"grades"|"finance";

const permit=(access:Access,key:string)=>access.role==="OWNER"||access.permissions.includes(key);

const feature=(access:Access,key:string)=>access.features?.[key]===true;

const statuses:Record<string,string>={OPEN:"مفتوحة",CLOSED:"منتهية",COMPLETED:"منتهية",CANCELLED:"ملغاة",PRESENT:"حاضر",LATE:"متأخر",ABSENT:"غائب"};

const friendly=(e:unknown)=>{const raw=e instanceof Error?e.message:"تعذر تنفيذ العملية";const known:Record<string,string>={ATTENDANCE_EXCEPTION_REQUIRED:"هذا الطالب ليس مسجلًا في المجموعة.",ATTENDANCE_EXCEPTION_REASON_REQUIRED:"يلزم كتابة سبب واضح للحضور الاستثنائي",SESSION_NOT_OPEN:"الحصة غير مفتوحة لتسجيل الحضور",SESSION_NOT_STARTED:"الحصة لم تبدأ بعد",STUDENT_NOT_FOUND:"لم يتم العثور على الطالب",CARD_NOT_FOUND:"البطاقة غير مسجلة بالنظام.",CARD_CREDENTIAL_NOT_FOUND:"البطاقة غير مسجلة بالنظام.",CREDENTIAL_NOT_FOUND:"البطاقة غير مسجلة بالنظام.",STUDENT_IDENTIFICATION_NOT_FOUND:"البطاقة غير مسجلة بالنظام.",VERSION_CONFLICT:"تم تعديل السجل من مكان آخر. حدّث الصفحة وحاول مرة أخرى.",GROUP_PAYMENT_EXCEEDS_REMAINING:"قيمة التحصيل أكبر من المتبقي على الطالب داخل هذه المجموعة",GROUP_NO_OUTSTANDING_DUES:"لا يوجد متبقي على الطالب داخل هذه المجموعة",OPEN_SHIFT_REQUIRED:"يجب فتح المكان الحالي قبل تنفيذ الإجراء المالي",GROUP_FEE_HISTORY_LOCKED:"يوجد تاريخ مالي مستخدم بالفعل؛ اختر تاريخًا جديدًا حتى يظل السجل محفوظًا",GROUP_FEE_EFFECTIVE_DATE_INVALID:"تاريخ التطبيق غير صحيح بالنسبة للسجل المالي الحالي",FEATURE_NOT_LICENSED:"هذه الميزة غير متاحة في الترخيص الحالي",PERMISSION_DENIED:"ليس لديك صلاحية لتنفيذ هذا الإجراء"};return known[raw]??(/^[A-Z0-9_:-]+$/.test(raw)?"تعذر تنفيذ العملية. راجع البيانات وحاول مرة أخرى.":raw);};

const uuid=()=>crypto.randomUUID();

const cairoDate=()=>{const parts=new Intl.DateTimeFormat("en-US",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()),get=(type:string)=>parts.find(x=>x.type===type)?.value??"";return `${get("year")}-${get("month")}-${get("day")}`;};

const money=(minor:unknown)=>`${(Number(minor??0)/100).toFixed(2)} ج.م`;

const validView=(value:string|null):value is GroupSheetView=>value==="all"||value==="attendance"||value==="grades"||value==="finance";

const shiftMonth=(month:string,delta:number)=>{const [year,mon]=month.split("-").map(Number),d=new Date(Date.UTC(year||2000,(mon||1)-1+delta,1));return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,"0")}`;};

const monthLabel=(month:string)=>{const [year,mon]=month.split("-").map(Number),d=new Date(Date.UTC(year||2000,(mon||1)-1,1));return new Intl.DateTimeFormat("ar-EG",{month:"long",year:"numeric",timeZone:"UTC"}).format(d);};

const shortSessionDate=(value:unknown)=>value?new Date(String(value)).toLocaleDateString("ar-EG",{timeZone:"Africa/Cairo",day:"numeric",month:"short"}):"—";

const sessionTime=(value:unknown)=>value?new Date(String(value)).toLocaleTimeString("ar-EG",{timeZone:"Africa/Cairo",hour:"numeric",minute:"2-digit",hour12:true}):"";



export function GroupDailySheet({

  workspace,access,onOpenStudent,onManageStudent,view,onViewChange,attendanceStartSignal=0,refreshSignal=0

}:{

  workspace:AnyRow;

  access:Access;

  onOpenStudent?:(student:AnyRow)=>void;

  onManageStudent?:(studentId:string)=>void;

  view?:GroupSheetView;

  onViewChange?:(view:GroupSheetView)=>void;

  attendanceStartSignal?:number;

  refreshSignal?:number;

}){

  const scope=usePlaceScopedApi(),group=workspace.group??workspace,students=workspace.students??[],today=cairoDate();

  const canAttendanceView=permit(access,"ATTENDANCE_VIEW")&&feature(access,"attendance"),canAttendanceRecord=permit(access,"ATTENDANCE_RECORD")&&feature(access,"attendance"),canAttendanceCancel=permit(access,"ATTENDANCE_CANCEL")&&feature(access,"attendance"),canGrades=permit(access,"GRADES_VIEW")&&feature(access,"grades"),canGradeRecord=permit(access,"GRADES_RECORD")&&feature(access,"grades"),canGradeManage=permit(access,"GRADES_MANAGE")&&feature(access,"grades"),canFinance=permit(access,"BILLING_VIEW")&&feature(access,"finance"),canCollect=permit(access,"PAYMENTS_COLLECT")&&feature(access,"finance"),canSpecialPrice=permit(access,"BILLING_SPECIAL_PRICE")&&feature(access,"finance"),canExempt=permit(access,"BILLING_EXEMPT")&&feature(access,"finance");

  const storageKey=`teacher-manager:group-sheet-view:${group.id}`;

  const [sheetView,setSheetView]=useState<GroupSheetView>(()=>{const stored=window.localStorage.getItem(storageKey);return view??(validView(stored)?stored:"all");});

  const [query,setQuery]=useState("");

  const [sessionChoices,setSessionChoices]=useState<AnyRow[]>(workspace.recentSessions??[]),[sessionId,setSessionId]=useState(""),[attendance,setAttendance]=useState<AnyRow|null>(null),[attendanceSnapshot,setAttendanceSnapshot]=useState<AnyRow|null>(null),[attendanceMonth,setAttendanceMonth]=useState(today.slice(0,7)),[attendanceMatrix,setAttendanceMatrix]=useState<AnyRow|null>(null),[credential,setCredential]=useState(""),[lastScannedStudent,setLastScannedStudent]=useState<AnyRow|null>(null),[showCloseConfirm,setShowCloseConfirm]=useState(false),[showBulkConfirm,setShowBulkConfirm]=useState(false),[correction,setCorrection]=useState<AnyRow|null>(null),[correctionReason,setCorrectionReason]=useState("تصحيح تسجيل الحضور"),[correctionStatus,setCorrectionStatus]=useState<"PRESENT"|"LATE"|"VOID">("PRESENT"),[assessments,setAssessments]=useState<AnyRow[]>([]),[gradeMatrix,setGradeMatrix]=useState<AnyRow|null>(null),[gradeDrafts,setGradeDrafts]=useState<Record<string,string>>({}),[gradeDirty,setGradeDirty]=useState<Record<string,boolean>>({}),[gradeSnapshot,setGradeSnapshot]=useState<AnyRow|null>(null),[financeSnapshot,setFinanceSnapshot]=useState<AnyRow|null>(null),[financeRows,setFinanceRows]=useState<AnyRow[]>([]),[financeFilter,setFinanceFilter]=useState("ALL"),[financeAction,setFinanceAction]=useState<AnyRow|null>(null),[financeAmount,setFinanceAmount]=useState(""),[financeEffectiveFrom,setFinanceEffectiveFrom]=useState(today),[financeReason,setFinanceReason]=useState(""),[title,setTitle]=useState("اختبار سريع"),[maxScore,setMaxScore]=useState("10"),[showGradeRefreshConfirm,setShowGradeRefreshConfirm]=useState(false),[busy,setBusy]=useState(""),[notice,setNotice]=useState("");

  const scanRef=useRef<HTMLInputElement|null>(null),gradeGroupRef=useRef(group.id);



  const changeView=(next:GroupSheetView)=>{setSheetView(next);window.localStorage.setItem(storageKey,next);onViewChange?.(next);};

  useEffect(()=>{if(view&&view!==sheetView)changeView(view);},[view,group.id]);

  useEffect(()=>{const stored=window.localStorage.getItem(storageKey);const next=view??(validView(stored)?stored:"all");setSheetView(next);setQuery("");setLastScannedStudent(null);setCorrection(null);setShowCloseConfirm(false);setShowBulkConfirm(false);},[group.id]);



  const loadAttendance=async(id:string)=>{setSessionId(id);setShowCloseConfirm(false);if(!id||!canAttendanceView){setAttendance(null);return;}setAttendance(await api<AnyRow>(`/api/v1/attendance/sessions/${id}`));};

  const loadAttendanceSnapshot=async()=>{if(!canAttendanceView){setAttendanceSnapshot(null);return;}const data=await scope.request<AnyRow>(`/api/v1/groups/${group.id}/attendance-snapshot`);if(data)setAttendanceSnapshot(data);};

  const loadAttendanceMatrix=async(month=attendanceMonth)=>{if(!canAttendanceView){setAttendanceMatrix(null);return;}const data=await scope.request<AnyRow>(`/api/v1/attendance/groups/${group.id}/matrix?month=${encodeURIComponent(month)}`);if(!data)return;setAttendanceMatrix(data);const matrixSessions=Array.isArray(data.sessions)?data.sessions:[];setSessionChoices(current=>{const map=new Map<string,AnyRow>();for(const row of [...matrixSessions,...current])if(row?.id&&!map.has(String(row.id)))map.set(String(row.id),row);return [...map.values()].sort((a,b)=>String(b.scheduledStart??"").localeCompare(String(a.scheduledStart??"")));});};

  const gradeCellKey=(assessment:string,student:string)=>`${assessment}::${student}`;

  const loadGradeMatrix=async()=>{if(!canGrades){setAssessments([]);setGradeMatrix(null);setGradeDrafts({});setGradeDirty({});return;}const data=await scope.request<AnyRow>(`/api/v1/academics/groups/${group.id}/matrix`);if(!data)return;const nextAssessments=(data.assessments??[]) as AnyRow[],records=(data.records??[]) as AnyRow[];setAssessments(nextAssessments);setGradeMatrix(data);setGradeDrafts(Object.fromEntries(records.map(record=>[gradeCellKey(String(record.assessmentId),String(record.studentId)),String(record.score)])));setGradeDirty({});};

  const loadGradeSnapshot=async()=>{if(!canGrades){setGradeSnapshot(null);return;}const data=await scope.request<AnyRow>(`/api/v1/groups/${group.id}/grade-snapshot`);if(data)setGradeSnapshot(data);};

  const loadFinance=async()=>{if(!canFinance){setFinanceSnapshot(null);setFinanceRows([]);return;}const data=await scope.request<AnyRow>(`/api/v1/billing/groups/${group.id}/snapshot?asOf=${encodeURIComponent(today)}`);if(!data)return;setFinanceSnapshot(data);setFinanceRows(((data.rows??[]) as AnyRow[]).map((row:AnyRow)=>({...row,studentId:row.student?.id,outstandingMinor:row.remainingMinor??0,arrearsMinor:row.overdueMinor??0})))};

  const resetFinanceAction=()=>{setFinanceAction(null);setFinanceAmount("");setFinanceEffectiveFrom(today);setFinanceReason("");};

  const openFinanceAction=(mode:"COLLECT"|"SPECIAL"|"EXEMPT"|"DEFAULT",row:AnyRow)=>{setFinanceAction({mode,row});setFinanceAmount(mode==="COLLECT"?String(Number(row.remainingMinor??0)/100):mode==="SPECIAL"?String(Number(row.currentFeeMinor??0)/100):"");setFinanceEffectiveFrom(today);setFinanceReason("");};

  const collectForGroup=async()=>{const row=financeAction?.row,amount=Math.round(Number(financeAmount)*100);if(financeAction?.mode!=="COLLECT"||!row?.student?.id)return;if(!Number.isFinite(amount)||amount<=0)return setNotice("اكتب مبلغ التحصيل بشكل صحيح");if(amount>Number(row.remainingMinor??0))return setNotice("قيمة التحصيل أكبر من المتبقي على الطالب داخل هذه المجموعة");setBusy(`finance-collect-${row.student.id}`);try{const result=await api<AnyRow>(`/api/v1/payments/groups/${group.id}/students/${row.student.id}/collect`,{method:"POST",body:JSON.stringify({amountMinor:amount,idempotencyKey:`group-pay-${uuid()}`,...(financeReason.trim()?{note:financeReason.trim()}:{})})});setNotice(`تم تسجيل التحصيل النقدي${result?.payment?.receiptNumber?` · إيصال ${result.payment.receiptNumber}`:""}`);resetFinanceAction();await loadFinance();}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const setSpecialPrice=async()=>{const row=financeAction?.row,amount=Math.round(Number(financeAmount)*100);if(financeAction?.mode!=="SPECIAL"||!row?.student?.id)return;if(!Number.isFinite(amount)||amount<=0)return setNotice("اكتب السعر الخاص بشكل صحيح");if(financeReason.trim().length<3)return setNotice("اكتب سبب السعر الخاص");setBusy(`finance-special-${row.student.id}`);try{await api(`/api/v1/billing/groups/${group.id}/students/${row.student.id}/fee-override`,{method:"PUT",body:JSON.stringify({amountMinor:amount,effectiveFrom:financeEffectiveFrom,reason:financeReason.trim(),...(row.override?.version?{expectedVersion:Number(row.override.version)}:{})})});setNotice("تم حفظ السعر الخاص مع الاحتفاظ بالتاريخ المالي");resetFinanceAction();await loadFinance();}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const setExemption=async()=>{const row=financeAction?.row;if(financeAction?.mode!=="EXEMPT"||!row?.student?.id)return;if(financeReason.trim().length<3)return setNotice("اكتب سبب الإعفاء");setBusy(`finance-exempt-${row.student.id}`);try{await api(`/api/v1/billing/groups/${group.id}/students/${row.student.id}/fee-exemption`,{method:"PUT",body:JSON.stringify({effectiveFrom:financeEffectiveFrom,reason:financeReason.trim(),...(row.override?.version?{expectedVersion:Number(row.override.version)}:{})})});setNotice("تم تسجيل الإعفاء مع الاحتفاظ بالتاريخ المالي");resetFinanceAction();await loadFinance();}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const returnToGroupFee=async()=>{const row=financeAction?.row;if(financeAction?.mode!=="DEFAULT"||!row?.student?.id||!row.override)return;if(financeReason.trim().length<3)return setNotice("اكتب سبب الرجوع لسعر المجموعة");setBusy(`finance-default-${row.student.id}`);try{await api(`/api/v1/billing/groups/${group.id}/students/${row.student.id}/fee-override/clear`,{method:"POST",body:JSON.stringify({effectiveFrom:financeEffectiveFrom,reason:financeReason.trim(),expectedVersion:Number(row.override.version)})});setNotice("عاد الطالب إلى سعر المجموعة من التاريخ المحدد");resetFinanceAction();await loadFinance();}catch(e){setNotice(friendly(e));}finally{setBusy("");}};



  useEffect(()=>{const groupChanged=gradeGroupRef.current!==group.id;if(groupChanged)gradeGroupRef.current=group.id;setSessionChoices(workspace.recentSessions??[]);setNotice("");setAttendanceSnapshot(null);setAttendanceMatrix(null);setGradeSnapshot(null);setFinanceSnapshot(null);setFinanceAction(null);setFinanceFilter("ALL");const open=(workspace.recentSessions??[]).find((row:AnyRow)=>row.status==="OPEN")??(workspace.recentSessions??[])[0];if(open?.id&&canAttendanceView)void loadAttendance(open.id).catch(e=>setNotice(friendly(e)));else{setSessionId("");setAttendance(null);}if(canAttendanceView){void loadAttendanceSnapshot().catch(e=>setNotice(friendly(e)));void loadAttendanceMatrix(attendanceMonth).catch(e=>setNotice(friendly(e)));}if(canGrades){const hasUnsavedGrades=Object.values(gradeDirty).some(Boolean);if(groupChanged||!hasUnsavedGrades)void loadGradeMatrix().catch(e=>setNotice(friendly(e)));else setNotice("تم تحديث باقي البيانات، واحتفظنا بتغييرات الدرجات غير المحفوظة. احفظها أو استخدم تحديث الجدول لاختيار ما تريد.");void loadGradeSnapshot().catch(e=>setNotice(friendly(e)));}if(canFinance)void loadFinance().catch(e=>setNotice(friendly(e)));},[group.id,scope.generation,refreshSignal,workspace]);

  useEffect(()=>{if(sheetView==="attendance"&&canAttendanceView)void loadAttendanceMatrix(attendanceMonth).catch(e=>setNotice(friendly(e)));},[attendanceMonth,sheetView,scope.generation,refreshSignal]);

  useEffect(()=>{if(sheetView==="attendance"&&sessionId&&attendance?.session?.status==="OPEN")setTimeout(()=>scanRef.current?.focus(),0);},[sheetView,sessionId,attendance?.session?.status]);



  const refreshAttendance=async(targetSessionId=sessionId)=>{const jobs:Promise<unknown>[]=[loadAttendanceSnapshot(),loadAttendanceMatrix(attendanceMonth)];if(targetSessionId)jobs.push(loadAttendance(targetSessionId));await Promise.all(jobs);};

  const openToday=async()=>{setBusy("start-attendance");try{const result=await api<AnyRow>(`/api/v1/scheduling/groups/${group.id}/start-attendance`,{method:"POST",body:JSON.stringify({})}),session=result.session;if(!session?.id)throw new Error("تعذر بدء الحضور");setSessionChoices(current=>[session,...current.filter(row=>row.id!==session.id)]);setAttendanceMonth(today.slice(0,7));await loadAttendance(session.id);await loadAttendanceMatrix(today.slice(0,7));setNotice(result.startMode==="ONE_OFF"?"تم بدء حصة جديدة وأصبح تسجيل الحضور جاهزًا":result.startMode==="EXISTING_OPEN"?"تم استكمال الحصة المفتوحة الحالية":"تم بدء حصة اليوم وأصبح تسجيل الحضور جاهزًا");setTimeout(()=>scanRef.current?.focus(),0);}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  useEffect(()=>{if(attendanceStartSignal>0&&canAttendanceRecord){changeView("attendance");void openToday();}},[attendanceStartSignal]);



  const recordAttendance=async(studentId:string,status:"PRESENT"|"LATE",targetSessionId=sessionId)=>{if(!targetSessionId)return setNotice("اختر الحصة أولًا");const student=students.find((row:AnyRow)=>row.id===studentId)??attendanceMatrix?.students?.find((row:AnyRow)=>row.id===studentId)??null,existing=attendanceFor(studentId);if(existing&&!existing.voidedAt){if(existing.status===status){setNotice(`${student?.fullName??"الطالب"} مسجل بالفعل ${status==="PRESENT"?"حاضر":"متأخر"} في هذه الحصة`);return;}if(!canAttendanceCancel){setNotice("تغيير حالة حضور مسجلة يحتاج صلاحية تصحيح الحضور.");return;}const selectedSession=sessionChoices.find((row:AnyRow)=>String(row.id)===String(targetSessionId))??attendance?.session??{id:targetSessionId};setCorrection({record:{...existing,sessionId:existing.sessionId??targetSessionId,studentId:existing.studentId??studentId},student,session:selectedSession});setCorrectionStatus(status);setCorrectionReason("تغيير حالة الحضور أثناء الحصة");return;}setBusy(studentId);try{const result=await api<AnyRow>("/api/v1/attendance/manual",{method:"POST",body:JSON.stringify({sessionId:targetSessionId,studentId,status,idempotencyKey:`group-sheet-${uuid()}`})});await refreshAttendance(targetSessionId);setNotice(result?.duplicate?`${student?.fullName??"الطالب"} مسجل بالفعل في هذه الحصة`:status==="PRESENT"?"تم تسجيل الحضور":"تم تسجيل التأخير");}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const scanAttendance=async()=>{const code=credential.trim();if(!sessionId)return setNotice("اختر الحصة أولًا");if(!code)return;setBusy("scan");try{const result=await api<AnyRow>("/api/v1/attendance/scan",{method:"POST",body:JSON.stringify({sessionId,credential:code,status:"PRESENT",idempotencyKey:`group-scan-${uuid()}`})});const student=students.find((row:AnyRow)=>row.id===result?.student?.id)??attendanceMatrix?.students?.find((row:AnyRow)=>row.id===result?.student?.id)??result?.student??null;setLastScannedStudent(student);setCredential("");await refreshAttendance(sessionId);setNotice(result?.duplicate?`${result?.student?.fullName??"الطالب"} مسجل بالفعل في هذه الحصة`:`تم تسجيل حضور ${result?.student?.fullName??"الطالب"}`);}catch(e){setCredential("");setNotice(friendly(e));}finally{setBusy("");setTimeout(()=>scanRef.current?.focus(),0);}};

  const markAllPresent=async()=>{if(!sessionId||!attendance?.roster?.length)return;setShowBulkConfirm(false);setBusy("bulk");try{const result=await api<AnyRow>(`/api/v1/attendance/sessions/${sessionId}/mark-unrecorded-present`,{method:"POST",body:JSON.stringify({})});await refreshAttendance(sessionId);setNotice(Number(result.recorded??0)>0?`تم تسجيل ${result.recorded} طالب حاضر. راجع الاستثناءات قبل إنهاء الحضور.`:"كل طلاب كشف الحصة لديهم تسجيل بالفعل.");}catch(e){setNotice(friendly(e));}finally{setBusy("");setTimeout(()=>scanRef.current?.focus(),0);}};

  const closeAttendance=async()=>{if(!sessionId)return;setBusy("close");try{await api(`/api/v1/attendance/sessions/${sessionId}/close`,{method:"POST",body:JSON.stringify({})});setShowCloseConfirm(false);await refreshAttendance(sessionId);setNotice("تم إنهاء الحضور وتسجيل الغياب للطلاب الذين لم يسجلوا حضورًا");}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const applyCorrection=async()=>{if(!correction?.record?.id||!correctionReason.trim())return setNotice("اكتب سبب التصحيح");setBusy("correction");try{const record=correction.record;if(!record.voidedAt)await api(`/api/v1/attendance/${record.id}/cancel`,{method:"POST",body:JSON.stringify({reason:correctionReason.trim(),expectedVersion:Number(record.version)})});if(correctionStatus!=="VOID")await api("/api/v1/attendance/manual",{method:"POST",body:JSON.stringify({sessionId:record.sessionId,studentId:record.studentId,status:correctionStatus,idempotencyKey:`group-correction-${uuid()}`})});setCorrection(null);setCorrectionReason("تصحيح تسجيل الحضور");await refreshAttendance(record.sessionId);setNotice(correctionStatus==="VOID"?"تم إلغاء التسجيل مع الاحتفاظ بسبب التصحيح في السجل":"تم حفظ التصحيح مع الاحتفاظ بسجل العملية");}catch(e){setNotice(friendly(e));}finally{setBusy("");}};



  const createAssessment=async()=>{if(title.trim().length<2)return setNotice("اكتب اسم الاختبار");const max=Number(maxScore);if(!Number.isFinite(max)||max<=0)return setNotice("اكتب الدرجة النهائية بشكل صحيح");setBusy("assessment-create");try{await api<AnyRow>(`/api/v1/groups/${group.id}/assessments`,{method:"POST",body:JSON.stringify({title:title.trim(),assessmentType:"OTHER",maxScore:max,assessmentDate:new Date().toISOString()})});await Promise.all([loadGradeMatrix(),loadGradeSnapshot()]);setNotice("تم إنشاء الاختبار وإضافته إلى جدول الدرجات");}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const changeGradeDraft=(assessmentId:string,studentId:string,value:string)=>{const key=gradeCellKey(assessmentId,studentId);setGradeDrafts(current=>({...current,[key]:value}));setGradeDirty(current=>({...current,[key]:true}));};

  const requestGradeMatrixRefresh=()=>{if(Object.values(gradeDirty).some(Boolean)){setShowGradeRefreshConfirm(true);setNotice("لديك تغييرات درجات غير محفوظة. اختر حفظها أو تجاهلها قبل تحديث الجدول.");return;}void loadGradeMatrix().catch(e=>setNotice(friendly(e)));};

  const saveGradeChanges=async()=>{const dirtyKeys=Object.keys(gradeDirty).filter(key=>gradeDirty[key]);if(!dirtyKeys.length)return setNotice("لا توجد تغييرات جديدة لحفظها");const assessmentMap=new Map(assessments.map(row=>[String(row.id),row])),results:AnyRow[]=[];for(const key of dirtyKeys){const [assessmentId,studentId]=key.split("::"),assessment=assessmentMap.get(String(assessmentId)),raw=gradeDrafts[key]??"",score=Number(raw),max=Number(assessment?.maxScore??0);if(!assessmentId||!studentId||!assessment)return setNotice("تعذر تحديد الاختبار لأحد التعديلات");if(raw.trim()===""||!Number.isFinite(score)||score<0||(max>0&&score>max))return setNotice(`راجع ${assessment.title}: الدرجة يجب أن تكون بين 0 و ${max}`);results.push({assessmentId,studentId,score});}setBusy("grades-save");try{const saved=await api<AnyRow>(`/api/v1/academics/groups/${group.id}/results`,{method:"PUT",body:JSON.stringify({results})});await Promise.all([loadGradeMatrix(),loadGradeSnapshot()]);setNotice(`تم حفظ ${Number(saved.count??results.length)} درجة وتسجيل العملية`);}catch(e){setNotice(friendly(e));}finally{setBusy("");}};

  const attendanceFor=(studentId:string)=>attendance?.roster?.find((row:AnyRow)=>row.id===studentId)?.attendance??attendance?.records?.find((row:AnyRow)=>row.studentId===studentId)??null;

  const todayAttendanceFor=(studentId:string)=>attendanceSnapshot?.todayAttendanceByStudent?.[studentId]??null,lastAttendanceFor=(studentId:string)=>attendanceSnapshot?.lastAttendanceByStudent?.[studentId]??null;

  const latestGradeFor=(studentId:string)=>gradeSnapshot?.latestGradeByStudent?.[studentId]??null;

  const gradeRecordFor=(assessmentId:string,studentId:string)=>((gradeMatrix?.records??[]) as AnyRow[]).find(record=>String(record.assessmentId)===String(assessmentId)&&String(record.studentId)===String(studentId))??null;

  const financeFor=(studentId:string)=>financeRows.find(row=>row.studentId===studentId)??null;

  const todayWeekday=new Date(`${today}T00:00:00.000Z`).getUTCDay(),hasRuleToday=(group.scheduleRules??[]).some((row:AnyRow)=>Number(row.weekday)===todayWeekday&&today>=String(row.startsOn).slice(0,10)&&today<=String(row.endsOn).slice(0,10)),hasTodayClass=Boolean(attendanceSnapshot?.hasTodaySession)||hasRuleToday;

  const attendanceDate=(value:unknown)=>value?new Date(String(value)).toLocaleDateString("ar-EG",{timeZone:"Africa/Cairo",weekday:"long",day:"numeric",month:"long"}):"";

  const normalizedQuery=query.trim().toLowerCase(),visibleStudents=students.filter((student:AnyRow)=>!normalizedQuery||String(student.fullName??"").toLowerCase().includes(normalizedQuery)||String(student.studentCode??"").toLowerCase().includes(normalizedQuery));

  const gradeStudents=((gradeMatrix?.students??students) as AnyRow[]).filter((student:AnyRow)=>!normalizedQuery||String(student.fullName??"").toLowerCase().includes(normalizedQuery)||String(student.studentCode??"").toLowerCase().includes(normalizedQuery)),gradeAssessments=(gradeMatrix?.assessments??assessments) as AnyRow[],dirtyGradeCount=Object.values(gradeDirty).filter(Boolean).length;

  const matrixStudents=((attendanceMatrix?.students??[]) as AnyRow[]).filter((student:AnyRow)=>!normalizedQuery||String(student.fullName??"").toLowerCase().includes(normalizedQuery)||String(student.studentCode??"").toLowerCase().includes(normalizedQuery));

  const matrixSessions=(attendanceMatrix?.sessions??[]) as AnyRow[],matrixRecords=(attendanceMatrix?.records??[]) as AnyRow[];

  const matrixRecord=(studentId:string,session:string)=>matrixRecords.find((record:AnyRow)=>record.studentId===studentId&&record.sessionId===session)??null;

  const matrixCounts=(studentId:string)=>{const active=matrixRecords.filter((record:AnyRow)=>record.studentId===studentId&&!record.voidedAt);return {total:matrixSessions.length,present:active.filter((r:AnyRow)=>r.status==="PRESENT").length,late:active.filter((r:AnyRow)=>r.status==="LATE").length,absent:active.filter((r:AnyRow)=>r.status==="ABSENT").length};};

  const sessionOpen=attendance?.session?.status==="OPEN",activeSessionRecords=((attendance?.records??[]) as AnyRow[]).filter((record:AnyRow)=>!record.voidedAt),presentCount=activeSessionRecords.filter((r:AnyRow)=>r.status==="PRESENT").length,lateCount=activeSessionRecords.filter((r:AnyRow)=>r.status==="LATE").length,registeredStudentIds=new Set(activeSessionRecords.map((r:AnyRow)=>r.studentId)),unrecordedCount=Math.max(0,Number(attendance?.roster?.length??0)-registeredStudentIds.size);

  const profileStudent=lastScannedStudent,profileId=profileStudent?.id,profileAttendance=profileId?attendanceFor(profileId):null,profileLast=profileId?lastAttendanceFor(profileId):null,profileGrade=profileId?latestGradeFor(profileId):null,profileFinance=profileId?financeFor(profileId):null;

  const financeStatusLabels:Record<string,string>={PAID:"مسدد",PARTIALLY_PAID:"مسدد جزئيًا",UNPAID:"غير مسدد",OVERDUE:"متأخر",NOT_DUE:"لم يحن الاستحقاق",NO_FEE:"لا توجد رسوم",EXEMPT:"معفي"},feeTypeLabels:Record<string,string>={PER_SESSION:"لكل حصة",WEEKLY:"أسبوعي",MONTHLY:"شهري",EVERY_N_MONTHS:"كل عدة أشهر",TERM:"ترم",YEARLY:"سنوي",ONE_TIME:"مرة واحدة",CUSTOM:"مخصص"};

  const financeTotals=financeRows.reduce((acc,row)=>({required:acc.required+Number(row.requiredMinor??0),paid:acc.paid+Number(row.paidMinor??0),remaining:acc.remaining+Number(row.remainingMinor??0),overdue:acc.overdue+Number(row.overdueMinor??0)}),{required:0,paid:0,remaining:0,overdue:0});

  const financeVisibleRows=financeRows.filter((row:AnyRow)=>{const matchesSearch=!normalizedQuery||String(row.student?.fullName??"").toLowerCase().includes(normalizedQuery)||String(row.student?.studentCode??"").toLowerCase().includes(normalizedQuery);if(!matchesSearch)return false;if(financeFilter==="ALL")return true;if(financeFilter==="SPECIAL_PRICE")return row.feeSource==="SPECIAL_PRICE";if(financeFilter==="EXEMPT")return row.feeSource==="EXEMPT";if(financeFilter==="OVERDUE")return Number(row.overdueMinor??0)>0;return row.currentStatus===financeFilter;});

  const showAttendance=(sheetView==="all"||sheetView==="attendance")&&canAttendanceView,showGrades=(sheetView==="all"||sheetView==="grades")&&canGrades,showFinance=(sheetView==="all"||sheetView==="finance")&&canFinance,columnCount=3+(showAttendance?(sheetView==="all"?2:1):0)+(showGrades?1:0)+(showFinance?1:0);



  return <div className="group-sheet">

    <div className="group-sheet-heading">

      <div><p className="eyebrow">ورقة المجموعة</p><h3>{sheetView==="all"?"نظرة شاملة":sheetView==="attendance"?"الحضور":sheetView==="grades"?"الدرجات":"المالية"}</h3><p className="muted">{sheetView==="all"?"ملخص تشغيلي سريع لكل طالب في نفس الجدول.":sheetView==="attendance"?"مسح سريع وحضور يدوي وسجل شهري في نفس ورقة المجموعة.":sheetView==="grades"?"إدخال درجات الاختبار المحدد مباشرة داخل الجدول.":"متابعة رسوم وتحصيل كل طالب داخل هذه المجموعة فقط، مع الحفاظ على السجل المالي."}</p></div>

      <div className="group-sheet-selector">

        <label><span>عرض الورقة</span><select value={sheetView} onChange={e=>changeView(e.target.value as GroupSheetView)}><option value="all">الكل</option>{canAttendanceView&&<option value="attendance">الحضور</option>}{canGrades&&<option value="grades">الدرجات</option>}{canFinance&&<option value="finance">المالية</option>}</select></label>

        <label><span>بحث داخل المجموعة</span><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="الاسم أو الكود"/></label>

      </div>

    </div>



    {sheetView==="attendance"&&canAttendanceView&&<>

      <div className="attendance-workbench-controls">

        <div className="attendance-session-controls"><label><span>الحصة التي تسجل فيها الآن</span><select value={sessionId} onChange={e=>void loadAttendance(e.target.value)}><option value="">اختر حصة</option>{sessionChoices.filter(row=>row.status!=="CANCELLED").map(row=><option key={row.id} value={row.id}>{shortSessionDate(row.scheduledStart)} · {sessionTime(row.scheduledStart)} — {statuses[row.status]??"حصة"}</option>)}</select></label>{canAttendanceRecord&&<button onClick={()=>void openToday()} disabled={busy==="start-attendance"}>{busy==="start-attendance"?"جاري فتح الحصة…":sessionOpen?"استكمال الحصة":"بدء حصة جديدة"}</button>}</div>

        <div className="attendance-month-controls"><button className="secondary" onClick={()=>setAttendanceMonth(month=>shiftMonth(month,-1))}>الشهر السابق</button><label><span>سجل شهر</span><input type="month" value={attendanceMonth} onChange={e=>setAttendanceMonth(e.target.value||today.slice(0,7))}/></label><button className="secondary" disabled={attendanceMonth>=today.slice(0,7)} onClick={()=>setAttendanceMonth(month=>shiftMonth(month,1))}>الشهر التالي</button></div>

      </div>



      <div className="attendance-operational-grid">

        <section className="attendance-live-card">

          <div className="attendance-live-heading"><div><p className="eyebrow">قراءة البطاقة والحضور اليدوي</p><h4>{sessionId?"الحصة جاهزة":"اختر أو افتح حصة"}</h4></div>{attendance?.session?.status&&<span className="sheet-status">{statuses[attendance.session.status]??attendance.session.status}</span>}</div>

          {canAttendanceRecord&&<><label className="attendance-scan-field"><span>مسح سريع</span><input ref={scanRef} value={credential} disabled={!sessionId||!sessionOpen||busy==="scan"||busy==="bulk"||busy==="close"} onChange={e=>setCredential(e.target.value)} placeholder="رمز البطاقة / الباركود / كود الطالب" onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void scanAttendance();}}}/></label><div className="attendance-live-actions"><button onClick={()=>void scanAttendance()} disabled={!sessionId||!sessionOpen||!credential.trim()||busy==="scan"}>تسجيل حضور</button><button className="secondary" onClick={()=>setShowBulkConfirm(true)} disabled={!sessionId||!sessionOpen||!attendance?.roster?.length||Boolean(busy)}>تحديد غير المسجلين حاضر</button><button className="secondary" onClick={()=>setShowCloseConfirm(true)} disabled={!sessionId||!sessionOpen||Boolean(busy)}>إنهاء الحضور</button></div></>}

          {sessionId&&<div className="attendance-live-summary"><span>حاضر <strong>{presentCount}</strong></span><span>متأخر <strong>{lateCount}</strong></span><span>لم يسجل <strong>{unrecordedCount}</strong></span></div>}{sessionId&&!sessionOpen&&<p className="muted">هذه الحصة منتهية. يمكنك مراجعة السجل أو استخدام التصحيح الموثق إذا لزم.</p>}

        </section>



        <aside className="attendance-student-profile">

          {profileStudent?<><div className="attendance-profile-head">{profileStudent.photoUrl?<img src={profileStudent.photoUrl} alt=""/>:<div className="attendance-profile-avatar">{String(profileStudent.fullName??"ط").trim().slice(0,1)}</div>}<div><small>آخر طالب تم التعرف عليه</small><h4>{profileStudent.fullName}</h4><span>{profileStudent.studentCode??"بدون كود"}</span></div></div><dl><div><dt>الصف</dt><dd>{profileStudent.gradeLevel??group.gradeLevel??"—"}</dd></div><div><dt>المجموعة</dt><dd>{group.name}</dd></div><div><dt>حالة الحصة</dt><dd>{profileAttendance&&!profileAttendance.voidedAt?`${statuses[profileAttendance.status]??"مسجل"}${profileAttendance.occurredAt?` · ${sessionTime(profileAttendance.occurredAt)}`:""}`:"لم يسجل"}</dd></div><div><dt>آخر حضور</dt><dd>{profileLast?`${statuses[profileLast.status]??"مسجل"} · ${shortSessionDate(profileLast.sessionScheduledStart??profileLast.occurredAt)}`:"—"}</dd></div><div><dt>آخر درجة</dt><dd>{profileGrade?`${profileGrade.score} من ${profileGrade.maxScore} · ${profileGrade.title}`:"—"}</dd></div><div><dt>الحالة المالية</dt><dd>{profileFinance?(Number(profileFinance.outstandingMinor??0)>0?`متبقي ${money(profileFinance.outstandingMinor)}`:"لا يوجد مستحق"):"—"}</dd></div></dl>{onOpenStudent&&<button className="secondary" onClick={()=>onOpenStudent(profileStudent)}>فتح الملف الكامل</button>}</>:<div className="attendance-profile-empty"><strong>بروفايل الطالب</strong><p>سيظل آخر طالب تم مسح كوده ظاهرًا هنا حتى يتم مسح كود طالب آخر.</p></div>}

        </aside>

      </div>



      {showBulkConfirm&&<div className="attendance-confirm-box"><strong>تحديد غير المسجلين في كشف الحصة حاضر؟</strong><p>سيتم تسجيل الطلاب الموجودين في كشف هذه الحصة فقط والذين لا يملكون حضورًا حاليًا كـ «حاضر». الطالب المنضم بعد وقت الحصة يظهر «خارج كشف الحصة» ولا يُسجل جماعيًا حفاظًا على السجل التاريخي.</p><div className="actions"><button onClick={()=>void markAllPresent()} disabled={Boolean(busy)}>تأكيد</button><button className="secondary" onClick={()=>setShowBulkConfirm(false)}>إلغاء</button></div></div>}

      {showCloseConfirm&&<div className="attendance-confirm-box"><strong>راجع ملخص الحضور قبل الإنهاء</strong><div className="attendance-close-stats"><span>حاضر <b>{presentCount}</b></span><span>متأخر <b>{lateCount}</b></span><span>لم يسجل <b>{unrecordedCount}</b></span></div><p>عند الإنهاء سيتم إثبات الغياب تلقائيًا للطلاب المؤهلين الذين لم يسجلوا.</p><div className="actions"><button onClick={()=>void closeAttendance()} disabled={busy==="close"}>إنهاء الحضور</button><button className="secondary" onClick={()=>setShowCloseConfirm(false)}>مراجعة مرة أخرى</button></div></div>}

      {correction&&<div className="attendance-confirm-box attendance-correction-box"><strong>تصحيح حضور {correction.student?.fullName??"الطالب"}</strong><p>{shortSessionDate(correction.session?.scheduledStart)} · الحالة الحالية: {statuses[correction.record?.status]??"مسجل"}</p><div className="form-grid"><label><span>التصحيح</span><select value={correctionStatus} onChange={e=>setCorrectionStatus(e.target.value as "PRESENT"|"LATE"|"VOID")}><option value="PRESENT">حاضر</option><option value="LATE">متأخر</option><option value="VOID">إلغاء التسجيل فقط</option></select></label><label><span>سبب التصحيح</span><input value={correctionReason} onChange={e=>setCorrectionReason(e.target.value)} placeholder="اكتب سببًا واضحًا"/></label></div><div className="actions"><button onClick={()=>void applyCorrection()} disabled={Boolean(busy)||correctionReason.trim().length<3}>حفظ التصحيح</button><button className="secondary" onClick={()=>setCorrection(null)}>إلغاء</button></div></div>}



      <div className="attendance-matrix-heading"><div><p className="eyebrow">سجل الحضور الشهري</p><h4>{monthLabel(attendanceMonth)} · {matrixSessions.length} حصة</h4></div><p className="muted">الطلاب صفوف والحصص أعمدة. اضغط على تسجيل موجود لتصحيحه إذا كانت لديك الصلاحية.</p></div>

      <div className="table-wrap attendance-matrix-wrap"><table className="attendance-matrix"><thead><tr><th className="attendance-sticky-col">الطالب</th>{sessionId&&<th className="attendance-current-action-col">الحصة الحالية</th>}{matrixSessions.map((session:AnyRow)=><th key={session.id}><span>{shortSessionDate(session.scheduledStart)}</span><small>{sessionTime(session.scheduledStart)}</small></th>)}<th>إجمالي</th><th>حضور</th><th>تأخير</th><th>غياب</th></tr></thead><tbody>{matrixStudents.map((student:AnyRow)=>{const counts=matrixCounts(student.id),rowAttendance=attendanceFor(student.id),inCurrentRoster=Boolean(attendance?.roster?.some((row:AnyRow)=>row.id===student.id)),isBusy=busy===student.id;return <tr key={student.id}><td className="attendance-sticky-col"><button className="student-link" onClick={()=>onOpenStudent?.(student)} disabled={!onOpenStudent}><strong>{student.fullName}</strong><small>{student.studentCode??"بدون كود"}</small></button></td>{sessionId&&<td className="attendance-current-action-col"><div className="sheet-cell-stack">{rowAttendance&&!rowAttendance.voidedAt?<span className="sheet-status">{statuses[rowAttendance.status]??"مسجل"}</span>:inCurrentRoster?<span className="muted">لم يسجل</span>:<span className="muted">خارج كشف الحصة</span>}{canAttendanceRecord&&sessionOpen&&inCurrentRoster&&<div className="sheet-inline-actions"><button disabled={isBusy} onClick={()=>void recordAttendance(student.id,"PRESENT")}>حاضر</button><button className="secondary" disabled={isBusy} onClick={()=>void recordAttendance(student.id,"LATE")}>متأخر</button></div>}</div></td>}{matrixSessions.map((session:AnyRow)=>{const record=matrixRecord(student.id,session.id);return <td key={session.id}>{record?<button type="button" className={`attendance-matrix-status ${record.voidedAt?"voided":String(record.status??"").toLowerCase()}`} disabled={!canAttendanceCancel||Boolean(record.voidedAt)} title={record.voidedAt?`ملغي: ${record.voidReason??""}`:"اضغط للتصحيح"} onClick={()=>{setCorrection({record,student,session});setCorrectionStatus(record.status==="PRESENT"?"LATE":"PRESENT");setCorrectionReason("تصحيح تسجيل الحضور");}}>{record.voidedAt?"ملغي":statuses[record.status]??"مسجل"}</button>:<span className="attendance-empty-cell">—</span>}</td>})}<td className="attendance-count">{counts.total}</td><td className="attendance-count present">{counts.present}</td><td className="attendance-count late">{counts.late}</td><td className="attendance-count absent">{counts.absent}</td></tr>;})}{!matrixStudents.length&&<tr><td colSpan={Math.max(6,matrixSessions.length+6)}><p className="muted empty-sheet-row">{attendanceMatrix?"لا توجد سجلات مطابقة في هذا الشهر.":"جارٍ تحميل سجل الشهر…"}</p></td></tr>}</tbody></table></div>

    </>}



    {sheetView==="grades"&&<>

      <div className="grade-matrix-toolbar">

        <div><p className="eyebrow">جدول الدرجات</p><h4>{gradeAssessments.length} اختبار · {gradeStudents.length} طالب</h4><p className="muted">الطلاب صفوف والاختبارات أعمدة. عدّل أي خلية ثم احفظ كل التغييرات مرة واحدة.</p></div>

        <div className="grade-toolbar-actions">{canGradeRecord&&<button onClick={()=>void saveGradeChanges()} disabled={!dirtyGradeCount||busy==="grades-save"}>{busy==="grades-save"?"جاري الحفظ…":dirtyGradeCount?`حفظ التغييرات (${dirtyGradeCount})`:"لا توجد تغييرات"}</button>}<button className="secondary" onClick={requestGradeMatrixRefresh} disabled={busy==="grades-save"}>تحديث الجدول</button></div>

      </div>

      {showGradeRefreshConfirm&&<div className="attendance-confirm-box"><strong>لديك تغييرات درجات غير محفوظة</strong><p>تحديث الجدول الآن سيعيد القيم المحفوظة من قاعدة البيانات. يمكنك الحفظ أولًا، أو تجاهل التغييرات بوضوح، أو الرجوع للجدول بدون فقد أي شيء.</p><div className="actions"><button onClick={()=>{setShowGradeRefreshConfirm(false);void saveGradeChanges();}} disabled={busy==="grades-save"}>حفظ التغييرات</button><button className="secondary" onClick={()=>{setShowGradeRefreshConfirm(false);void loadGradeMatrix().then(()=>setNotice("تم تحديث جدول الدرجات بالقيم المحفوظة")).catch(e=>setNotice(friendly(e)));}} disabled={busy==="grades-save"}>تجاهل التغييرات وتحديث</button><button className="secondary" onClick={()=>setShowGradeRefreshConfirm(false)}>إلغاء</button></div></div>}

      {canGradeManage&&<div className="group-sheet-controls"><div className="quick-assessment"><label><span>اختبار جديد</span><input value={title} onChange={e=>setTitle(e.target.value)} placeholder="اسم الاختبار"/></label><label><span>الدرجة النهائية</span><input type="number" min="1" value={maxScore} onChange={e=>setMaxScore(e.target.value)}/></label><button onClick={()=>void createAssessment()} disabled={busy==="assessment-create"}>{busy==="assessment-create"?"جاري الإنشاء…":"إنشاء الاختبار"}</button></div></div>}

      <div className="table-wrap grade-matrix-wrap"><table className="grade-matrix"><thead><tr><th className="grade-sticky-col">الطالب</th>{gradeAssessments.map((assessment:AnyRow)=><th key={assessment.id}><div className="grade-assessment-head"><strong>{assessment.title}</strong><span>من {assessment.maxScore}</span><small>{shortSessionDate(assessment.assessmentDate)}</small></div></th>)}</tr></thead><tbody>{gradeStudents.map((student:AnyRow)=>{const operational=student.serviceStatus==="ACTIVE"||student.serviceStatus==="GRACE";return <tr key={student.id}><td className="grade-sticky-col"><button className="student-link" onClick={()=>onOpenStudent?.(student)} disabled={!onOpenStudent}><strong>{student.fullName}</strong><small>{student.studentCode??"بدون كود"}</small>{!operational&&<span className="grade-blocked-label">غير متاح للتسجيل</span>}</button></td>{gradeAssessments.map((assessment:AnyRow)=>{const key=gradeCellKey(String(assessment.id),String(student.id)),record=gradeRecordFor(String(assessment.id),String(student.id)),value=gradeDrafts[key]??(record?.score===undefined||record?.score===null?"":String(record.score)),dirty=Boolean(gradeDirty[key]);return <td key={assessment.id} className={dirty?"grade-cell dirty":"grade-cell"}><input aria-label={`درجة ${student.fullName} في ${assessment.title}`} type="number" min="0" max={Number(assessment.maxScore)} step="any" value={value} placeholder="—" disabled={!canGradeRecord||!operational||busy==="grades-save"} onChange={e=>changeGradeDraft(String(assessment.id),String(student.id),e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&dirtyGradeCount>0){e.preventDefault();void saveGradeChanges();}}}/><small>{record?`المحفوظ: ${record.score}`:"لم تسجل"}</small></td>})}</tr>})}{!gradeStudents.length&&<tr><td colSpan={Math.max(1,gradeAssessments.length+1)}><p className="muted empty-sheet-row">لا يوجد طلاب مطابقون للبحث.</p></td></tr>}{gradeStudents.length>0&&!gradeAssessments.length&&<tr><td><p className="muted empty-sheet-row">أنشئ أول اختبار ليظهر جدول الدرجات.</p></td></tr>}</tbody></table></div>

    </>}





    {sheetView==="finance"&&canFinance&&<>

      <section className="group-finance-overview">

        <div className="group-finance-policy"><div><p className="eyebrow">رسوم المجموعة</p><h4>{financeSnapshot?.currentPolicy?`${money(financeSnapshot.currentPolicy.plan?.amountMinor)} · ${feeTypeLabels[String(financeSnapshot.currentPolicy.plan?.type??"")]??"نظام رسوم"}`:financeSnapshot?.scheduledPolicy?`${money(financeSnapshot.scheduledPolicy.plan?.amountMinor)} · ${feeTypeLabels[String(financeSnapshot.scheduledPolicy.plan?.type??"")]??"نظام رسوم"}`:"لم يتم تحديد رسوم افتراضية للمجموعة"}</h4><small>{financeSnapshot?.currentPolicy?`سارية من ${String(financeSnapshot.currentPolicy.effectiveFrom??"")}`:financeSnapshot?.scheduledPolicy?`تم حفظها وستبدأ من ${String(financeSnapshot.scheduledPolicy.effectiveFrom??"")}`:"يمكن إضافة سعر المجموعة من إعدادات الرسوم بدون التأثير على السجل القديم."}</small></div><label><span>تصفية الطلاب</span><select value={financeFilter} onChange={e=>setFinanceFilter(e.target.value)}><option value="ALL">الكل</option><option value="PAID">مسدد</option><option value="PARTIALLY_PAID">مسدد جزئيًا</option><option value="UNPAID">غير مسدد</option><option value="OVERDUE">لديه متأخرات</option><option value="NOT_DUE">لم يحن الاستحقاق</option><option value="NO_FEE">لا توجد رسوم</option><option value="SPECIAL_PRICE">سعر خاص</option><option value="EXEMPT">معفي</option></select></label></div>

        <div className="group-finance-summary"><button className={financeFilter==="PAID"?"active":""} onClick={()=>setFinanceFilter("PAID")}><span>مسدد</span><strong>{Number(financeSnapshot?.currentSummary?.PAID??0)}</strong></button><button className={financeFilter==="PARTIALLY_PAID"?"active":""} onClick={()=>setFinanceFilter("PARTIALLY_PAID")}><span>جزئي</span><strong>{Number(financeSnapshot?.currentSummary?.PARTIALLY_PAID??0)}</strong></button><button className={financeFilter==="UNPAID"?"active":""} onClick={()=>setFinanceFilter("UNPAID")}><span>غير مسدد</span><strong>{Number(financeSnapshot?.currentSummary?.UNPAID??0)}</strong></button><button className={financeFilter==="OVERDUE"?"active":""} onClick={()=>setFinanceFilter("OVERDUE")}><span>لديه متأخرات</span><strong>{financeRows.filter((row:AnyRow)=>Number(row.overdueMinor??0)>0).length}</strong></button><button className={financeFilter==="NOT_DUE"?"active":""} onClick={()=>setFinanceFilter("NOT_DUE")}><span>لم يحن</span><strong>{Number(financeSnapshot?.currentSummary?.NOT_DUE??0)}</strong></button></div><div className="group-finance-secondary-summary"><button className={financeFilter==="NO_FEE"?"active":""} onClick={()=>setFinanceFilter("NO_FEE")}><span>بدون رسوم محددة</span><strong>{Number(financeSnapshot?.currentSummary?.NO_FEE??0)}</strong></button><button className={financeFilter==="EXEMPT"?"active":""} onClick={()=>setFinanceFilter("EXEMPT")}><span>معفي</span><strong>{Number(financeSnapshot?.currentSummary?.EXEMPT??0)}</strong></button></div>

        <div className="group-finance-totals"><span>إجمالي المطلوب <b>{money(financeTotals.required)}</b></span><span>إجمالي المدفوع <b>{money(financeTotals.paid)}</b></span><span>إجمالي المتبقي <b>{money(financeTotals.remaining)}</b></span><span>إجمالي المتأخر <b>{money(financeTotals.overdue)}</b></span></div>

      </section>



      {financeAction&&<section className="finance-row-editor"><div className="finance-row-editor-head"><div><p className="eyebrow">{financeAction.mode==="COLLECT"?"تحصيل نقدي":financeAction.mode==="SPECIAL"?"سعر خاص":financeAction.mode==="EXEMPT"?"إعفاء":"الرجوع لسعر المجموعة"}</p><h4>{financeAction.row.student?.fullName}</h4><small>المتبقي داخل هذه المجموعة: {money(financeAction.row.remainingMinor)}</small></div><button className="secondary" onClick={resetFinanceAction}>إلغاء</button></div>

        {financeAction.mode==="COLLECT"?<div className="finance-editor-fields"><label><span>المبلغ بالجنيه</span><input type="number" min="0.01" step="0.01" value={financeAmount} onChange={e=>setFinanceAmount(e.target.value)}/></label><label><span>ملاحظة اختيارية</span><input value={financeReason} onChange={e=>setFinanceReason(e.target.value)} placeholder="مثال: سداد شهر سبتمبر"/></label><button onClick={()=>void collectForGroup()} disabled={busy.startsWith("finance-")}>تأكيد التحصيل النقدي</button></div>:<div className="finance-editor-fields"><label><span>يطبق من</span><input type="date" value={financeEffectiveFrom} onChange={e=>setFinanceEffectiveFrom(e.target.value||today)}/></label>{financeAction.mode==="SPECIAL"&&<label><span>السعر الخاص بالجنيه</span><input type="number" min="0.01" step="0.01" value={financeAmount} onChange={e=>setFinanceAmount(e.target.value)}/></label>}<label><span>السبب</span><input value={financeReason} onChange={e=>setFinanceReason(e.target.value)} placeholder="سبب واضح يحفظ في السجل"/></label><button onClick={()=>void (financeAction.mode==="SPECIAL"?setSpecialPrice():financeAction.mode==="EXEMPT"?setExemption():returnToGroupFee())} disabled={busy.startsWith("finance-")||financeReason.trim().length<3}>{financeAction.mode==="SPECIAL"?"حفظ السعر الخاص":financeAction.mode==="EXEMPT"?"تأكيد الإعفاء":"الرجوع لسعر المجموعة"}</button></div>}

      </section>}



      <div className="table-wrap group-finance-matrix-wrap"><table className="group-finance-matrix"><thead><tr><th>الطالب</th><th>السعر الحالي</th><th>المطلوب</th><th>المدفوع</th><th>المتبقي</th><th>المتأخر</th><th>آخر تحصيل</th><th>حالة الدورة الحالية</th><th>الإجراءات</th></tr></thead><tbody>{financeVisibleRows.map((row:AnyRow)=>{const student=row.student??{},isExempt=row.feeSource==="EXEMPT",noFee=row.feeSource==="NONE",displayStatus=String(row.currentStatus??row.status??""),canReturn=Boolean(row.override)&&((row.override.kind==="EXEMPT"&&canExempt)||(row.override.kind!=="EXEMPT"&&canSpecialPrice));return <tr key={student.id}><td><button className="student-link" onClick={()=>onOpenStudent?.(student)} disabled={!onOpenStudent}><strong>{student.fullName}</strong><small>{student.studentCode??"بدون كود"}</small></button></td><td><div className="sheet-cell-stack"><strong>{isExempt?"معفي":noFee?"لم يتم تحديد رسوم":money(row.currentFeeMinor)}</strong><small>{row.feeSource==="SPECIAL_PRICE"?"سعر خاص":row.feeSource==="GROUP_DEFAULT"?"سعر المجموعة":row.feeSource==="EXEMPT"?"إعفاء مسجل":"لا توجد سياسة رسوم"}</small></div></td><td>{money(row.requiredMinor)}</td><td>{money(row.paidMinor)}</td><td><strong>{money(row.remainingMinor)}</strong></td><td>{Number(row.overdueMinor??0)>0?<strong>{money(row.overdueMinor)}</strong>:"—"}</td><td>{row.latestPayment?<div className="sheet-cell-stack"><strong>{money(row.latestPayment.amountMinor)}</strong><small>{shortSessionDate(row.latestPayment.occurredAt)}</small></div>:"—"}</td><td><span className={`finance-state ${isExempt?"exempt":displayStatus.toLowerCase()}`}>{isExempt?"معفي":noFee?"لا توجد رسوم":financeStatusLabels[displayStatus]??"—"}</span>{row.legacyPlanOverlap&&<small className="finance-warning">يوجد اشتراك مالي قديم يحتاج مراجعة</small>}</td><td><div className="finance-row-actions">{canCollect&&Number(row.remainingMinor??0)>0&&<button onClick={()=>openFinanceAction("COLLECT",row)}>تحصيل</button>}{(canSpecialPrice||(canExempt&&!isExempt&&!noFee)||canReturn)&&<details className="finance-more-actions"><summary>إجراءات أخرى</summary><div className="finance-more-menu">{canSpecialPrice&&<button className="secondary" onClick={()=>openFinanceAction("SPECIAL",row)}>سعر خاص</button>}{canExempt&&!isExempt&&!noFee&&<button className="secondary" onClick={()=>openFinanceAction("EXEMPT",row)}>إعفاء</button>}{canReturn&&<button className="secondary" onClick={()=>openFinanceAction("DEFAULT",row)}>سعر المجموعة</button>}</div></details>}</div></td></tr>;})}{!financeVisibleRows.length&&<tr><td colSpan={9}><p className="muted empty-sheet-row">{financeRows.length?"لا توجد نتائج مطابقة للتصفية الحالية.":"لا توجد بيانات مالية لطلاب المجموعة حتى الآن."}</p></td></tr>}</tbody></table></div>

    </>}



    {sheetView!=="attendance"&&sheetView!=="grades"&&sheetView!=="finance"&&<div className="table-wrap group-operations-wrap"><table className="group-operations-table">

      <thead><tr><th>#</th><th>الطالب</th>{showAttendance&&<th>حضور اليوم</th>}{sheetView==="all"&&canAttendanceView&&<th>آخر حضور</th>}{showGrades&&<th>الدرجة</th>}{showFinance&&<th>الحالة المالية</th>}<th>الإجراءات</th></tr></thead>

      <tbody>{visibleStudents.map((student:AnyRow,index:number)=>{const todayAttendance=todayAttendanceFor(student.id),lastAttendance=lastAttendanceFor(student.id),latestGrade=latestGradeFor(student.id),finance=financeFor(student.id);return <tr key={student.id}>

        <td>{index+1}</td>

        <td><button className="student-link" onClick={()=>onOpenStudent?.(student)} disabled={!onOpenStudent}><strong>{student.fullName}</strong><small>{student.studentCode??"بدون كود"}</small></button></td>

        {showAttendance&&<td>{hasTodayClass?(todayAttendance?<span className="sheet-status">{statuses[todayAttendance.status]??"مسجل"}</span>:<span className="muted">لم يسجل بعد</span>):<span className="muted">لا توجد حصة اليوم</span>}</td>}

        {sheetView==="all"&&canAttendanceView&&<td>{lastAttendance?<div className="sheet-cell-stack"><span className="sheet-status">{statuses[lastAttendance.status]??"مسجل"}</span><small>{attendanceDate(lastAttendance.sessionScheduledStart??lastAttendance.occurredAt)}</small></div>:<span className="muted">لا يوجد سجل حضور</span>}</td>}

        {showGrades&&<td>{latestGrade?<div className="sheet-cell-stack"><strong>{latestGrade.title}</strong><span>{latestGrade.score} / {latestGrade.maxScore}</span></div>:<span className="muted">لا توجد درجات</span>}</td>}

        {showFinance&&<td>{finance?<div className="sheet-finance"><strong>{money(finance.outstandingMinor)}</strong><small>{Number(finance.arrearsMinor??0)>0?`متأخر ${money(finance.arrearsMinor)}`:Number(finance.outstandingMinor??0)>0?"يوجد متبقي":"لا يوجد مستحق"}</small></div>:<span className="muted">جارٍ التحميل</span>}</td>}

        <td><div className="sheet-inline-actions">{onOpenStudent&&<button className="secondary" onClick={()=>onOpenStudent(student)}>فتح الملف</button>}{onManageStudent&&<button className="secondary" onClick={()=>onManageStudent(student.id)}>إدارة العضوية</button>}</div></td>

      </tr>;})}{!visibleStudents.length&&<tr><td colSpan={columnCount}><p className="muted empty-sheet-row">{students.length?"لا توجد نتائج مطابقة للبحث.":"لا يوجد طلاب في هذه المجموعة حتى الآن."}</p></td></tr>}</tbody>

    </table></div>}

    {notice&&<p className="notice">{notice}</p>}

  </div>;

}

