from pathlib import Path
import re
import sqlite3
import sys

if len(sys.argv) != 2:
    raise SystemExit("usage: apply-migrations-to-db.py <db-path>")

root = Path.cwd()
migration_root = root / "apps" / "api" / "prisma" / "migrations"
paths = sorted(migration_root.glob("*/migration.sql"))

versions = []
for path in paths:
    match = re.match(r"^(\d{4})_", path.parent.name)
    if not match:
        continue
    versions.append((int(match.group(1)), path))

if not versions:
    raise SystemExit("NO_LOCAL_MIGRATIONS_FOUND")

actual = [version for version, _ in versions]
expected = list(range(1, versions[-1][0] + 1))
if actual != expected:
    raise SystemExit(
        f"LOCAL_MIGRATION_SEQUENCE_INVALID expected={expected} actual={actual}"
    )

db_path = Path(sys.argv[1])
db_path.parent.mkdir(parents=True, exist_ok=True)
conn = sqlite3.connect(db_path)

def table_exists(name: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (name,),
    ).fetchone() is not None

def installation_schema_version():
    if not table_exists("LocalInstallation"):
        return None
    columns = {
        row[1] for row in conn.execute('PRAGMA table_info("LocalInstallation")')
    }
    if "schemaVersion" not in columns:
        raise RuntimeError("LOCAL_INSTALLATION_SCHEMA_VERSION_COLUMN_MISSING")
    row = conn.execute(
        'SELECT "schemaVersion" FROM "LocalInstallation" ORDER BY rowid LIMIT 1'
    ).fetchone()
    if row is None:
        raise RuntimeError("LOCAL_INSTALLATION_ROW_MISSING")
    return int(row[0])

try:
    user_tables = [
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master "
            "WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
    ]

    current = installation_schema_version()
    if current is None:
        if user_tables:
            raise RuntimeError(
                "EXISTING_DATABASE_WITHOUT_LOCAL_INSTALLATION; "
                "refusing to guess migration state"
            )
        current = 0

    latest = versions[-1][0]
    if current < 0 or current > latest:
        raise RuntimeError(
            f"DATABASE_SCHEMA_VERSION_INVALID current={current} latest={latest}"
        )

    pending = [(version, path) for version, path in versions if version > current]

    if not pending:
        print(f"ALREADY_CURRENT {db_path} schemaVersion={current}")
    else:
        print(
            f"MIGRATING {db_path} schemaVersion={current} -> {latest} "
            f"pending={[version for version, _ in pending]}"
        )
        for version, path in pending:
            sql = path.read_text(encoding="utf-8")
            conn.executescript(sql)
            print(f"APPLIED_MIGRATION {path.parent.name}")

    final = installation_schema_version()
    if final != latest:
        raise RuntimeError(
            f"FINAL_SCHEMA_VERSION_MISMATCH final={final} expected={latest}"
        )

    foreign_key_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
    if foreign_key_errors:
        raise RuntimeError(
            f"FOREIGN_KEY_CHECK_FAILED {foreign_key_errors[:10]}"
        )

    integrity = conn.execute("PRAGMA integrity_check").fetchall()
    if integrity != [("ok",)]:
        raise RuntimeError(f"INTEGRITY_CHECK_FAILED {integrity}")

    conn.commit()
    print(f"APPLIED {db_path} schemaVersion={final}")
finally:
    conn.close()
