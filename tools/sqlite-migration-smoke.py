from pathlib import Path
import sqlite3, tempfile
sql=Path('apps/api/prisma/migrations/0001_foundation/migration.sql').read_text(encoding='utf-8')
with tempfile.TemporaryDirectory() as d:
    db=Path(d)/'foundation.db'; conn=sqlite3.connect(db); conn.executescript(sql)
    tables={r[0] for r in conn.execute("select name from sqlite_master where type='table'")}
    assert 'LocalInstallation' in tables and 'FoundationAuditEvent' in tables
    conn.execute('insert into LocalInstallation(id,installationId,schemaVersion,updatedAt) values(?,?,?,CURRENT_TIMESTAMP)',('1','install-1',1)); conn.commit()
    assert conn.execute('select count(*) from LocalInstallation').fetchone()[0]==1
    conn.close()
print('SQLITE_MIGRATION_SMOKE PASS')
