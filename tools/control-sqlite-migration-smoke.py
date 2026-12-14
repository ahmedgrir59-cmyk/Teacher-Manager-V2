from pathlib import Path
import sqlite3,tempfile
root=Path(__file__).resolve().parents[1]
migrations=root/'apps/control-service/prisma/migrations'
with tempfile.TemporaryDirectory(prefix='teacher-manager-control-smoke-') as temp_dir:
    db_path=Path(temp_dir)/'control-smoke.db'
    db=sqlite3.connect(str(db_path))
    try:
        applied=[]
        for d in sorted(p for p in migrations.iterdir() if p.is_dir()):
            sql=d/'migration.sql'
            if not sql.exists():
                continue
            db.executescript(sql.read_text(encoding='utf-8'))
            applied.append(d.name)
        tables={r[0] for r in db.execute("select name from sqlite_master where type='table'")}
        required={'License','LicenseDevice','ControlSession','RelayMessage','UpdateRelease','AdminAudit'}
        assert required<=tables,(required-tables)
        indexes={r[0] for r in db.execute("select name from sqlite_master where type='index'")}
        assert 'RelayMessage_licenseId_eventKey_key' in indexes
        assert 'License_activationCodeHash_key' in indexes
        license_cols={r[1] for r in db.execute('pragma table_info("License")')}
        device_cols={r[1] for r in db.execute('pragma table_info("LicenseDevice")')}
        assert 'activationCodeHash' in license_cols
        assert {'publicKeyPem','boundAt'}<=device_cols
        relay_cols={r[1] for r in db.execute('pragma table_info("RelayMessage")')}
        assert {'acceptedAt','providerStatus','providerUpdatedAt'}<=relay_cols
    finally:
        db.close()
print(f'CONTROL_SQLITE_MIGRATION PASS ({len(applied)} migrations)')
