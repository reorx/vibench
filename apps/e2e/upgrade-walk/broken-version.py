"""broken-version.py <commit>: makes a commit out of <commit> whose version does not start, and prints it: a migration is
added to the Server and to the sessions on the device, and the Dispatcher ends once it has done its own. An upgrade to it
gets as far as one can and has both databases to put back. No branch, checkout or index is touched: the commit belongs to
nothing, and git takes it away some day."""

import os
import re
import subprocess
import sys
import tempfile

NAME = '20990101000000_walk_probe'
SQL = 'CREATE TABLE `walk_probe` (`id` integer PRIMARY KEY);'
DISPATCHER = 'apps/dispatcher/src/dispatcher.ts'
MIGRATIONS = 'packages/sessions/src/device/migrations.ts'
base = sys.argv[1]
index = tempfile.TemporaryDirectory()
env = {**os.environ, 'GIT_INDEX_FILE': index.name + '/index'}


def git(*args, text=None):
    return subprocess.run(['git', *args], input=text, env=env, check=True, capture_output=True, text=True).stdout


def write(path, text):
    blob = git('hash-object', '-w', '--stdin', text=text).strip()
    git('update-index', '--add', '--cacheinfo', f'100644,{blob},{path}')


def changed(path, pattern, to):
    text, count = re.subn(pattern, to, git('show', f'{base}:{path}'))
    if count != 1:
        sys.exit(f'broken-version.py: {path} 里有 {count} 处像 {pattern}，应当是 1 处：代码变了，这里要跟着改')
    write(path, text)


git('read-tree', base)
for folder in ('apps/server/drizzle', 'packages/sessions/drizzle'):
    write(f'{folder}/{NAME}/migration.sql', SQL + '\n')
changed(MIGRATIONS, r'\n  \}\n\];\n$', f'\n  }},\n  {{ "name": "{NAME}", "statements": ["{SQL}"] }}\n];\n')
changed(
    DISPATCHER,
    r'( *)(const store = openDeviceStore\(.*\);\n)',
    r"\1\2\1if (Date.now() > 0) { log.error('this version migrates the sessions, then ends'); process.exit(1); }\n",
)
print(git('commit-tree', git('write-tree').strip(), '-p', base, '-m', '升级走查用：迁移后退出的版本').strip())
