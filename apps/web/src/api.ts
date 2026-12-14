declare global {
  interface Window {
    teacherManager?: {
      localApiBaseUrl: string|null;
      platform:string;
      versions:{electron:string};
      preferences?: {
        getTimetableRange:(userId:string)=>Promise<{start:number;end:number}|null>;
        setTimetableRange:(userId:string,range:{start:number;end:number})=>Promise<{ok:true}>;
      };
      system?: {
        status:()=>Promise<any>; refreshLicense:()=>Promise<any>; syncNow:()=>Promise<any>; createBackup:()=>Promise<any>; restoreBackup:()=>Promise<any>; exportDiagnostics:()=>Promise<any>;
        checkUpdate:()=>Promise<any>; stageUpdate:()=>Promise<any>; applyUpdate:(staged:any)=>Promise<any>; quitApp:()=>Promise<any>;
      };
    }
  }
}
const base=()=>window.teacherManager?.localApiBaseUrl??(import.meta.env.DEV?"":"http://127.0.0.1:3000");
let token:string|null=null;
export function setAuthToken(value:string|null){token=value;}
export async function api<T>(path:string,init:RequestInit={}):Promise<T>{const headers=new Headers(init.headers);headers.set("content-type","application/json");if(token)headers.set("authorization",`Bearer ${token}`);const res=await fetch(`${base()}${path}`,{...init,headers,credentials:"include"});const json=await res.json();if(!res.ok)throw new Error(json?.error?.message??"Request failed");return json.data as T;}
export async function apiFile(path:string,init:RequestInit={}):Promise<{blob:Blob;filename:string|null}>{
  const headers=new Headers(init.headers);
  if(token)headers.set("authorization",`Bearer ${token}`);
  const res=await fetch(`${base()}${path}`,{...init,headers,credentials:"include"});
  if(!res.ok){
    let message="Request failed";
    try{const json=await res.json();message=json?.error?.message??message;}catch{}
    throw new Error(message);
  }
  const disposition=res.headers.get("content-disposition")??"";
  const match=disposition.match(/filename="?([^";]+)"?/i);
  return {blob:await res.blob(),filename:match?.[1]??null};
}
