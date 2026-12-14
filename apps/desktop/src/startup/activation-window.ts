import { BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";

export type ActivationWindowResult={status:"PENDING"}|{status:"APPROVED";licenseId:string};

export async function requestLicenseActivation(verify:(activationCode:string)=>Promise<ActivationWindowResult>){
  const channel="tm:activation:submit";
  return await new Promise<string>((resolve,reject)=>{
    const win=new BrowserWindow({width:540,height:430,resizable:false,show:false,webPreferences:{preload:join(import.meta.dirname,"../activation-preload.cjs"),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
    let done=false;
    const cleanup=()=>ipcMain.removeHandler(channel);
    ipcMain.handle(channel,async(_event,raw)=>{
      const activationCode=String(raw??"").trim();
      if(activationCode.length<12)throw new Error("ACTIVATION_CODE_INVALID");
      const result=await verify(activationCode);
      if(result.status==="PENDING")return {status:"PENDING"};
      done=true;cleanup();resolve(result.licenseId);win.close();return {status:"APPROVED"};
    });
    win.on("closed",()=>{cleanup();if(!done)reject(new Error("LICENSE_ACTIVATION_CANCELLED"));});
    const html=`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><style>body{font-family:Segoe UI,Tahoma,sans-serif;background:#f4f6f9;margin:0;display:grid;place-items:center;height:100vh;color:#182033}.card{width:430px;background:white;padding:28px;border-radius:18px;border:1px solid #dfe4ec}.card h1{margin-top:0}.card p{color:#68748a;line-height:1.7}input,button{width:100%;padding:12px;border-radius:10px;font:inherit;box-sizing:border-box}input{border:1px solid #ccd4df;margin:10px 0;direction:ltr;text-align:center}button{border:0;background:#182033;color:white;font-weight:700;cursor:pointer}.status{min-height:52px;color:#46536a;line-height:1.7;margin:10px 0}.waiting{color:#8a5a00}.ok{color:#176b3a}.err{color:#a52b2b}</style></head><body><div class="card"><h1>تفعيل Teacher Manager</h1><p>أدخل كود التفعيل الذي أرسله لك صاحب النظام. بعد إرسال الطلب سيبقى البرنامج في انتظار موافقته على هذا الجهاز.</p><input id="license" autocomplete="off" placeholder="TM-ACT-XXXXX-XXXXX-XXXXX-XXXXX"><div class="status" id="status"></div><button id="go">إرسال طلب التفعيل</button></div><script>let timer=null,busy=false,currentCode='';const human=e=>{const m=String(e?.message||e||'');if(m.includes('ACTIVATION_REQUEST_REJECTED'))return 'تم رفض طلب تفعيل هذا الجهاز. تواصل مع صاحب النظام.';if(m.includes('LICENSE_ALREADY_BOUND'))return 'هذا الترخيص مرتبط بجهاز آخر.';if(m.includes('LICENSE_EXPIRED'))return 'انتهت مدة هذا الترخيص.';if(m.includes('ACTIVATION_CODE_INVALID'))return 'كود التفعيل غير صحيح أو لم يعد صالحًا.';if(m.includes('DEVICE_PROOF_INVALID'))return 'تعذر التحقق من هوية هذا الجهاز.';return 'تعذر التفعيل. تأكد من الاتصال وحاول مرة أخرى.'};async function check(auto=false){if(busy)return;currentCode=(license.value||currentCode).trim();if(currentCode.length<12){status.className='status err';status.textContent='اكتب كود التفعيل كاملًا.';return}busy=true;go.disabled=true;status.className='status';status.textContent=auto?'جاري التحقق من الموافقة...':'جاري إرسال طلب التفعيل...';try{const r=await window.teacherManagerActivation.submit(currentCode);if(r?.status==='PENDING'){status.className='status waiting';status.textContent='تم إرسال طلب التفعيل. في انتظار موافقة صاحب النظام... وسيتم التحقق تلقائيًا.';go.textContent='تحقق الآن';go.disabled=false;busy=false;clearTimeout(timer);timer=setTimeout(()=>check(true),4000);return}status.className='status ok';status.textContent='تمت الموافقة وتفعيل الجهاز.';}catch(e){clearTimeout(timer);status.className='status err';status.textContent=human(e);go.textContent='إعادة المحاولة';go.disabled=false;busy=false}}go.onclick=()=>check(false);</script></body></html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    win.once("ready-to-show",()=>win.show());
  });
}
