import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("teacherManagerActivation",Object.freeze({submit:(licenseId:string)=>ipcRenderer.invoke("tm:activation:submit",licenseId)}));
