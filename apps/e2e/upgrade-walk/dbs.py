# Which version each database belongs to: the last migration of every live, copied and set-aside database.
# dbs.py sessions: only how many sessions of each agent the device's store has, by their status.
import glob, os, sqlite3, sys, urllib.parse
D = '/private/tmp/vb-w3/home/.vibench/'
if sys.argv[1:] == ['sessions']:
    for path in glob.glob(D + 'dispatcher/*/sessions.sqlite'):
        db = sqlite3.connect('file:' + urllib.parse.quote(path) + '?mode=ro', uri=True)
        for agent, status, count in db.execute('select agent, status, count(*) from as_sessions group by 1, 2'):
            print(agent, status, count)
    sys.exit()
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
