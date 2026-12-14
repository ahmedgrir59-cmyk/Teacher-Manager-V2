import { contextBridge, ipcRenderer } from "electron";
const apiArg=process.argv.find(value=>value.startsWith("--tm-api-base-url="));const localApiBaseUrl=apiArg?.slice("--tm-api-base-url=".length)??null;
contextBridge.exposeInMainWorld("teacherManager",Object.freeze({
  platform:process.platform, localApiBaseUrl, versions:Object.freeze({electron:process.versions.electron}),
  preferences:Object.freeze({
    getTimetableRange:(userId:string)=>ipcRenderer.invoke("tm:preferences:timetable-range:get",userId),
    setTimetableRange:(userId:string,range:{start:number;end:number})=>ipcRenderer.invoke("tm:preferences:timetable-range:set",userId,range)
  }),
  system:Object.freeze({
    status:()=>ipcRenderer.invoke("tm:system:status"), refreshLicense:()=>ipcRenderer.invoke("tm:license:refresh"), syncNow:()=>ipcRenderer.invoke("tm:sync:now"),
    createBackup:()=>ipcRenderer.invoke("tm:backup:create"), restoreBackup:()=>ipcRenderer.invoke("tm:backup:restore"), exportDiagnostics:()=>ipcRenderer.invoke("tm:support:diagnostics"),
    checkUpdate:()=>ipcRenderer.invoke("tm:update:check"), stageUpdate:()=>ipcRenderer.invoke("tm:update:stage"), applyUpdate:(staged:any)=>ipcRenderer.invoke("tm:update:apply",staged), quitApp:()=>ipcRenderer.invoke("tm:app:quit")
  })
}));
