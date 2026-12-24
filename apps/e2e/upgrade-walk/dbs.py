# Which version each database belongs to: the last migration of every live, copied and set-aside database.
import glob, os, sqlite3, urllib.parse
D = '/private/tmp/vb-w3/home/.vibench/'
print('current', os.readlink(D + 'current'))
found = [p for pattern in ('data/**/*.sqlite*', 'dispatcher/**/*sqlite*', 'backups/**/*.sqlite*') for p in glob.glob(D + pattern, recursive=True)]
for path in sorted(p for p in found if os.path.isfile(p) and not p.endswith(('-wal', '-shm', '.json')) and open(p, 'rb').read(6) == b'SQLite' and '.bak-' not in p):
    db = sqlite3.connect('file:' + urllib.parse.quote(path) + '?mode=ro' + ('&immutable=1' if 'backups' in path or 'failed' in path or 'rollback' in path else ''), uri=True)
    tables = [r[0] for r in db.execute("select name from sqlite_master where name like '%migrations'")]
    said = []
    for table in tables:
        said.append(str(db.execute(f'select count(*), max(name) from "{table}"').fetchone()))
    print(' '.join(said), path.replace(D, ''))
    db.close()
