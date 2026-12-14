import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function sqliteDatabaseUrlForPath(databasePath: string): string {
  const normalized = databasePath.replace(/\\/g, "/");
  if (!normalized.trim()) throw new Error("LOCAL_DATABASE_PATH_INVALID");
  return `file:${normalized}`;
}

export type TimetableRangePreference={start:number;end:number};
type DesktopPreferences={version?:number;timetableRanges?:Record<string,TimetableRangePreference>;[key:string]:unknown};
const preferencesFileName='ui-preferences.json';
function validPreferenceUserId(userId:string){return Boolean(userId.trim())&&userId.length<=200&&!['__proto__','prototype','constructor'].includes(userId);}
function validTimetableRange(value:unknown):value is TimetableRangePreference{if(!value||typeof value!=='object')return false;const range=value as {start?:unknown;end?:unknown};return Number.isInteger(range.start)&&Number.isInteger(range.end)&&Number(range.start)>=0&&Number(range.end)<=1439&&Number(range.end)-Number(range.start)>60;}
async function readDesktopPreferences(userDataDir:string):Promise<DesktopPreferences>{try{const parsed=JSON.parse(await readFile(join(userDataDir,preferencesFileName),'utf8'));return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as DesktopPreferences:{};}catch(error:any){if(error?.code==='ENOENT'||error instanceof SyntaxError)return {};throw error;}}
export async function readTimetableRangePreference(userDataDir:string,userId:string):Promise<TimetableRangePreference|null>{if(!validPreferenceUserId(userId))return null;const preferences=await readDesktopPreferences(userDataDir),value=preferences.timetableRanges?.[userId];return validTimetableRange(value)?{start:value.start,end:value.end}:null;}
const preferenceWriteQueues=new Map<string,Promise<void>>();
export async function writeTimetableRangePreference(userDataDir:string,userId:string,range:TimetableRangePreference):Promise<void>{if(!validPreferenceUserId(userId))throw new Error('TIMETABLE_PREFERENCE_USER_INVALID');if(!validTimetableRange(range))throw new Error('TIMETABLE_PREFERENCE_RANGE_INVALID');const previous=preferenceWriteQueues.get(userDataDir)??Promise.resolve();const current=previous.catch(()=>{}).then(async()=>{const preferences=await readDesktopPreferences(userDataDir);await mkdir(userDataDir,{recursive:true});await writeFile(join(userDataDir,preferencesFileName),JSON.stringify({...preferences,version:1,timetableRanges:{...(preferences.timetableRanges??{}),[userId]:{start:range.start,end:range.end}}},null,2)+'\n',{encoding:'utf8',mode:0o600});});preferenceWriteQueues.set(userDataDir,current);try{await current;}finally{if(preferenceWriteQueues.get(userDataDir)===current)preferenceWriteQueues.delete(userDataDir);}}
