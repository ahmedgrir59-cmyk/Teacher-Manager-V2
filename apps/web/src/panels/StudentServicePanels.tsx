import { useEffect, useState } from "react";
import { api, apiFile } from "../api.js";
import { usePlaceScopedApi } from "../active-place/usePlaceScopedApi.js";

type Access={role:"OWNER"|"ASSISTANT";permissions:string[]};
type Capacity={
  paidStudentSlots:number;
  graceStudentSlots:number;
  totalStudentSlots:number;
  assignedSlots:number;
  highestAssignedSlot:number;
  availableSlots:number;
  capacityShortfall:number;
  waitingActiveStudents:number;
  enabledAssigned:number;
  pendingAssigned:number;
};
type WaitingStudent={
  id:string;
  studentCode:string;
  fullName:string;
  phone?:string|null;
  guardianName?:string|null;
  guardianPhone?:string|null;
  gradeLevel?:string|null;
  academicYear?:string|null;
};
type WaitingPage={total:number;limit:number;offset:number;rows:WaitingStudent[]};

const can=(access:Access,key:string)=>access.role==="OWNER"||access.permissions.includes(key);
const errorText=(e:unknown)=>e instanceof Error?e.message:"تعذر تنفيذ العملية";

function CapacityStats({capacity}:{capacity:Capacity}){
  return <div className="stat-grid">
    <article className="stat-card"><span>المقاعد المدفوعة</span><strong>{capacity.paidStudentSlots}</strong><small>ضمن الترخيص الحالي</small></article>
    <article className="stat-card"><span>هامش السماح</span><strong>{capacity.graceStudentSlots}</strong><small>مقاعد سماح إضافية</small></article>
    <article className="stat-card"><span>المستخدم من السعة</span><strong>{capacity.highestAssignedSlot}</strong><small>المقاعد المحجوزة لا يعاد استخدامها</small></article>
    <article className="stat-card"><span>المتاح للتفعيل</span><strong>{capacity.availableSlots}</strong><small>يمكن تخصيصها لطلاب جدد</small></article>
    <article className="stat-card"><span>بانتظار التفعيل</span><strong>{capacity.waitingActiveStudents}</strong><small>على كل الأماكن</small></article>
  </div>;
}

export function StudentServiceDashboardCard({access}:{access:Access}){
  const allowed=can(access,"STUDENTS_VIEW")&&can(access,"STUDENTS_SERVICE_ACTIVATE");
  const [capacity,setCapacity]=useState<Capacity|null>(null),[notice,setNotice]=useState("");
  useEffect(()=>{if(!allowed)return;void api<Capacity>("/api/v1/students/service-capacity").then(setCapacity).catch(e=>setNotice(errorText(e)));},[allowed]);
  if(!allowed)return null;
  return <section className="dashboard-block">
    <div className="block-heading"><div><p className="eyebrow">ترخيص الطلاب</p><h2>سعة خدمة الطلاب</h2><p className="muted">تسجيل الطالب لا يستهلك مقعدًا. المقعد يُحجز فقط عند تفعيل الخدمة صراحة.</p></div></div>
    {capacity?<><CapacityStats capacity={capacity}/>{capacity.capacityShortfall>0&&<p className="notice">السعة الحالية أقل من عدد المقاعد المحجوزة تاريخيًا بمقدار {capacity.capacityShortfall}. لن يتم تخصيص مقاعد جديدة حتى تصبح السعة أعلى من آخر مقعد محجوز.</p>}</>:<p className="muted">جاري تحميل بيانات الترخيص…</p>}
    {notice&&<p className="notice">{notice}</p>}
  </section>;
}

export function StudentServiceManager({access,onChanged}:{access:Access;onChanged?:()=>void}){
  const scope=usePlaceScopedApi();
  const allowed=can(access,"STUDENTS_VIEW")&&can(access,"STUDENTS_SERVICE_ACTIVATE");
  const pageSize=50;
  const [capacity,setCapacity]=useState<Capacity|null>(null),[page,setPage]=useState<WaitingPage>({total:0,limit:pageSize,offset:0,rows:[]});
  const [search,setSearch]=useState(""),[appliedSearch,setAppliedSearch]=useState(""),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");

  const load=async(offset=page.offset,term=appliedSearch)=>{
    if(!allowed||scope.loading||!scope.activePlaceId)return;
    const q=new URLSearchParams({placeId:scope.activePlaceId,limit:String(pageSize),offset:String(offset)});
    if(term)q.set("search",term);
    const [cap,waiting]=await Promise.all([
      api<Capacity>("/api/v1/students/service-capacity"),
      scope.request<WaitingPage>(`/api/v1/students/service-waiting?${q.toString()}`)
    ]);
    setCapacity(cap);
    if(waiting){setPage(waiting);if(waiting.rows.length===0&&waiting.total>0&&offset>0){const fallback=Math.max(0,offset-pageSize);const q2=new URLSearchParams({placeId:scope.activePlaceId,limit:String(pageSize),offset:String(fallback)});if(term)q2.set("search",term);const previous=await scope.request<WaitingPage>(`/api/v1/students/service-waiting?${q2.toString()}`);if(previous)setPage(previous);}}
  };

  useEffect(()=>{setSelected([]);setSearch("");setAppliedSearch("");setNotice("");setPage({total:0,limit:pageSize,offset:0,rows:[]});if(allowed&&!scope.loading&&scope.activePlaceId)void load(0,"").catch(e=>setNotice(errorText(e)));},[scope.activePlaceId,scope.generation,scope.loading,allowed]);

  if(!allowed)return null;
  if(!scope.activePlaceId)return <section className="op-section"><h2>تفعيل خدمة الطلاب</h2><p className="muted">اختر المكان أولًا لإدارة الطلاب المنتظرين.</p></section>;

  const selectedSet=new Set(selected),available=Number(capacity?.availableSlots??0),tooMany=selected.length>available;
  const toggle=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id]);
  const selectPage=()=>setSelected(current=>[...new Set([...current,...page.rows.map(row=>row.id)])]);
  const runSearch=async()=>{const term=search.trim();setAppliedSearch(term);setSelected([]);setBusy(true);setNotice("");try{await load(0,term);}catch(e){setNotice(errorText(e));}finally{setBusy(false);}};
  const activate=async()=>{
    if(!selected.length)return;
    if(tooMany)return setNotice(`المحدد ${selected.length} طالب بينما المتاح ${available} فقط.`);
    setBusy(true);setNotice("");
    try{
      const result=await api<{activatedCount:number;alreadyAssignedCount:number}>("/api/v1/students/service-activation",{method:"POST",body:JSON.stringify({studentIds:selected})});
      setSelected([]);
      setNotice(`تم تفعيل ${result.activatedCount} طالب بنجاح${result.alreadyAssignedCount?`، و${result.alreadyAssignedCount} كان مفعّلًا بالفعل`:""}.`);
      await load(page.offset,appliedSearch);
      onChanged?.();
    }catch(e){setNotice(errorText(e));}finally{setBusy(false);}
  };
  const download=async()=>{
    setBusy(true);setNotice("");
    try{
      const q=new URLSearchParams({placeId:scope.activePlaceId!});if(appliedSearch)q.set("search",appliedSearch);
      const file=await apiFile(`/api/v1/students/service-waiting.xlsx?${q.toString()}`);
      const url=URL.createObjectURL(file.blob),a=document.createElement("a");a.href=url;a.download=file.filename??"students-waiting.xlsx";document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
      setNotice(`تم تجهيز ملف إكسل ويحتوي قائمة الانتظار الحالية${appliedSearch?" المطابقة للبحث":""}.`);
    }catch(e){setNotice(errorText(e));}finally{setBusy(false);}
  };

  return <section className="op-section">
    <h2>تفعيل خدمة الطلاب</h2>
    <p className="muted">الطلاب المسجلون يظلون في الانتظار حتى تختارهم للتفعيل. الأرشفة لا تعيد المقعد للاستخدام.</p>
    {capacity&&<CapacityStats capacity={capacity}/>}
    {capacity?.capacityShortfall? <p className="notice">لا يمكن تخصيص مقاعد جديدة حاليًا لأن السعة أقل من المقاعد المحجوزة تاريخيًا.</p>:null}
    <div className="toolbar">
      <input value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")void runSearch();}} placeholder="بحث في المنتظرين بالاسم / الكود / الهاتف"/>
      <button onClick={()=>void runSearch()} disabled={busy}>بحث</button>
      <button className="secondary" onClick={()=>void download()} disabled={busy||page.total===0}>تنزيل المنتظرين إكسل</button>
    </div>
    <div className="actions">
      <button className="secondary" onClick={selectPage} disabled={!page.rows.length||busy}>تحديد الصفحة</button>
      <button className="secondary" onClick={()=>setSelected([])} disabled={!selected.length||busy}>إلغاء التحديد</button>
      <button onClick={()=>void activate()} disabled={!selected.length||busy||tooMany||available<=0}>تفعيل الخدمة للمحدد ({selected.length})</button>
    </div>
    {tooMany&&<p className="notice">عدد الطلاب المحددين أكبر من المقاعد المتاحة. قلل التحديد قبل التفعيل.</p>}
    <p className="muted">في المكان الحالي: {page.total} طالب بانتظار التفعيل · المحدد {selected.length} · المتاح في الترخيص {available}</p>
    {page.rows.length?<div className="table-wrap"><table><thead><tr><th>اختيار</th><th>الاسم</th><th>الكود</th><th>الهاتف</th><th>ولي الأمر</th><th>الصف</th><th>العام الدراسي</th></tr></thead><tbody>{page.rows.map(row=><tr key={row.id}><td><input type="checkbox" checked={selectedSet.has(row.id)} onChange={()=>toggle(row.id)} aria-label={`اختيار ${row.fullName}`}/></td><td>{row.fullName}</td><td>{row.studentCode}</td><td>{row.phone??"—"}</td><td>{row.guardianName??"—"}</td><td>{row.gradeLevel??"—"}</td><td>{row.academicYear??"—"}</td></tr>)}</tbody></table></div>:<p className="muted">{busy?"جاري التحميل…":"لا يوجد طلاب بانتظار التفعيل ضمن البحث الحالي."}</p>}
    <div className="actions">
      <button className="secondary" disabled={busy||page.offset===0} onClick={()=>void load(Math.max(0,page.offset-pageSize),appliedSearch)}>السابق</button>
      <span className="muted">{page.total?`${page.offset+1}–${Math.min(page.offset+page.rows.length,page.total)} من ${page.total}`:"0"}</span>
      <button className="secondary" disabled={busy||page.offset+page.rows.length>=page.total} onClick={()=>void load(page.offset+pageSize,appliedSearch)}>التالي</button>
    </div>
    {notice&&<p className="notice">{notice}</p>}
  </section>;
}
