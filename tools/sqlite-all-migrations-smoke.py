from pathlib import Path
import sqlite3, tempfile, uuid
root=Path('apps/api/prisma/migrations')
files=sorted(root.glob('*/migration.sql'))
with tempfile.TemporaryDirectory() as d:
    db=Path(d)/'teacher-manager.db'; conn=sqlite3.connect(db)
    conn.execute('PRAGMA foreign_keys=ON')
    for f in files: conn.executescript(f.read_text(encoding='utf-8'))
    tables={r[0] for r in conn.execute("select name from sqlite_master where type='table'")}
    required={'User','Place','WorkShift','Student','StudyGroup','GroupMembership','GroupScheduleRule','ScheduledSession','AuditLog'}
    assert required.issubset(tables), required-tables
    installation_rows=conn.execute('select installationId,schemaVersion from LocalInstallation order by createdAt,id').fetchall()
    assert len(installation_rows)==1, installation_rows
    assert installation_rows[0][0], installation_rows
    assert installation_rows[0][1]==len(files), (installation_rows[0][1],len(files))
    now='2026-09-10 10:00:00'
    owner1=str(uuid.uuid4()); owner2=str(uuid.uuid4()); p1=str(uuid.uuid4())
    conn.execute('insert into User(id,email,displayName,role,passwordHash,createdAt,updatedAt) values(?,?,?,?,?,?,?)',(owner1,'owner@local','Owner','OWNER','x',now,now))
    try:
        conn.execute('insert into User(id,email,displayName,role,passwordHash,createdAt,updatedAt) values(?,?,?,?,?,?,?)',(owner2,'owner2@local','Owner2','OWNER','x',now,now)); raise AssertionError('second owner accepted')
    except sqlite3.IntegrityError: pass
    conn.execute('insert into Place(id,name,status,createdAt,updatedAt) values(?,?,?,?,?)',(p1,'Main','ACTIVE',now,now))
    sh1=str(uuid.uuid4()); sh2=str(uuid.uuid4())
    conn.execute('insert into WorkShift(id,userId,placeId,status,openedAt) values(?,?,?,?,?)',(sh1,owner1,p1,'OPEN',now))
    try:
        conn.execute('insert into WorkShift(id,userId,placeId,status,openedAt) values(?,?,?,?,?)',(sh2,owner1,p1,'OPEN',now)); raise AssertionError('second open shift accepted')
    except sqlite3.IntegrityError: pass
    s1=str(uuid.uuid4())
    conn.execute('insert into Student(id,studentCode,fullName,normalizedName,placeId,serviceStatus,activationOrdinal,createdAt,updatedAt) values(?,?,?,?,?,?,?,?,?)',(s1,'STU-1','Ahmed','ahmed',p1,'ACTIVE',1,now,now))
    conn.execute("update Student set status='ARCHIVED', archivedAt=? where id=?",(now,s1))
    try:
        conn.execute('insert into Student(id,studentCode,fullName,normalizedName,placeId,serviceStatus,activationOrdinal,createdAt,updatedAt) values(?,?,?,?,?,?,?,?,?)',(str(uuid.uuid4()),'STU-2','Ali','ali',p1,'ACTIVE',1,now,now)); raise AssertionError('activation ordinal reused')
    except sqlite3.IntegrityError: pass
    g1=str(uuid.uuid4()); conn.execute('insert into StudyGroup(id,name,normalizedName,capacity,placeId,teacherUserId,createdAt,updatedAt) values(?,?,?,?,?,?,?,?)',(g1,'Group A','group a',40,p1,owner1,now,now))
    try:
        conn.execute('insert into StudyGroup(id,name,normalizedName,capacity,placeId,teacherUserId,createdAt,updatedAt) values(?,?,?,?,?,?,?,?)',(str(uuid.uuid4()),'Group A','group a',40,p1,owner1,now,now)); raise AssertionError('duplicate group name accepted')
    except sqlite3.IntegrityError: pass
    r1=str(uuid.uuid4()); conn.execute('insert into GroupScheduleRule(id,groupId,weekday,localStartMinutes,durationMinutes,startsOn,endsOn,createdAt,updatedAt) values(?,?,?,?,?,?,?,?,?)',(r1,g1,1,600,90,'2026-09-01','2027-06-30',now,now))
    try:
        conn.execute('insert into GroupScheduleRule(id,groupId,weekday,localStartMinutes,durationMinutes,startsOn,endsOn,createdAt,updatedAt) values(?,?,?,?,?,?,?,?,?)',(str(uuid.uuid4()),g1,7,600,90,'2026-09-01','2027-06-30',now,now)); raise AssertionError('invalid weekday accepted')
    except sqlite3.IntegrityError: pass
    conn.commit(); conn.close()
print(f'SQLITE_ALL_MIGRATIONS_SMOKE PASS ({len(files)} migrations)')
