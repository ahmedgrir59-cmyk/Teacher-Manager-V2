import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readTimetableRangePreference, sqliteDatabaseUrlForPath, writeTimetableRangePreference } from '../src/local-storage.js';

describe('desktop local storage', () => {
  it('normalizes a Windows userData path for Prisma SQLite', () => {
    expect(sqliteDatabaseUrlForPath('C:\\Users\\Teacher\\AppData\\Teacher Manager\\teacher-manager.db'))
      .toBe('file:C:/Users/Teacher/AppData/Teacher Manager/teacher-manager.db');
  });

  it('persists and restores a timetable range per user', async () => {
    const dir=await mkdtemp(join(tmpdir(),'teacher-manager-preferences-'));
    try{
      await writeTimetableRangePreference(dir,'teacher-1',{start:540,end:1140});
      await expect(readTimetableRangePreference(dir,'teacher-1')).resolves.toEqual({start:540,end:1140});
      await expect(readTimetableRangePreference(dir,'teacher-2')).resolves.toBeNull();
    }finally{await rm(dir,{recursive:true,force:true});}
  });

  it('ignores corrupt preference files and rejects invalid ranges', async () => {
    const dir=await mkdtemp(join(tmpdir(),'teacher-manager-preferences-'));
    try{
      await writeFile(join(dir,'ui-preferences.json'),'{not-json','utf8');
      await expect(readTimetableRangePreference(dir,'teacher-1')).resolves.toBeNull();
      await expect(writeTimetableRangePreference(dir,'teacher-1',{start:1200,end:600})).rejects.toThrow('TIMETABLE_PREFERENCE_RANGE_INVALID');
    }finally{await rm(dir,{recursive:true,force:true});}
  });

  it('preserves concurrent timetable writes for different users', async () => {
    const dir=await mkdtemp(join(tmpdir(),'teacher-manager-preferences-'));
    try{
      await Promise.all([
        writeTimetableRangePreference(dir,'teacher-1',{start:540,end:1140}),
        writeTimetableRangePreference(dir,'teacher-2',{start:600,end:1200})
      ]);
      await expect(readTimetableRangePreference(dir,'teacher-1')).resolves.toEqual({start:540,end:1140});
      await expect(readTimetableRangePreference(dir,'teacher-2')).resolves.toEqual({start:600,end:1200});
    }finally{await rm(dir,{recursive:true,force:true});}
  });
});
