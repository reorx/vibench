"""The coordinator.yaml files of the walkthrough's host: the global one and one of a project. In the texts below ~ stands
for what goes before an effort, so what an update and a rollback must make of them is known without the product's code.
  config.py write               both as a version before the colon has them: opus/high
  config.py add-pi              puts pi/opus:high into the project's, as a person does after the update
  config.py is untouched        nobody has written to them since `write` or the last `add-pi`
  config.py is slash|colon      byte for byte that way of writing
Ends with 1, and says where, when they are not."""

import json
import os
import sys

R = '/private/tmp/vb-w3'
STATE = R + '/config.json'
GLOBAL = """# Which models do the work. In a comment opus/high stays as it is.
coordinator: { models: ["sonnet~medium", opus~low], read_project: false }
worker:
  models:
    - sonnet~high          # the first that can be used
    - codex/sol~medium     # not on this host: passed over
    - opus
roles:
  - name: review
    description: Reads what another has written, opus/high or not.
    models: [opus~xhigh, 'claude/sonnet~high']
    independent_check: true
"""
# With a BOM and CRLF, which both have to come through. No roles: the built-in ones are not the same in every version.
PROJECT = """\ufeffcoordinator:
  models: [opus~max, sonnet]
worker: { models: [claude/opus~high,PI sonnet~low] }
roles: []
""".replace('\n', '\r\n')
FILES = {R + '/home/.agents/coordinator.yaml': GLOBAL, R + '/project-own/.agents/coordinator.yaml': PROJECT}


def written(text, before_effort, pi):
    return text.replace('PI', ' pi/opus:high,' if pi else '').replace('~', before_effort).encode()


def looks(path):
    now = os.stat(path)
    return [now.st_ino, now.st_mtime_ns]


def read(path):
    with open(path, 'rb') as file:
        return file.read()


def keep(pi):
    with open(STATE, 'w') as file:
        json.dump({'pi': pi, 'looks': {path: looks(path) for path in FILES}}, file)


def compare(way):
    with open(STATE) as file:
        state = json.load(file)
    wrong = 0
    for path, text in FILES.items():
        if way == 'untouched':
            right = looks(path) == state['looks'][path]
        else:
            right = read(path) == written(text, {'slash': '/', 'colon': ':'}[way], state['pi'])
        if not right:
            wrong += 1
            print(f'not {way}: {path}\n{read(path).decode()}')
    return wrong


command, *rest = sys.argv[1:]
if command == 'write':
    for path, text in FILES.items():
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as file:
            file.write(written(text, '/', False))
    keep(False)
elif command == 'add-pi':
    path = R + '/project-own/.agents/coordinator.yaml'
    before, after = (written(PROJECT, ':', pi) for pi in (False, True))
    if read(path) != before:
        sys.exit(f'{path} is not as an update leaves it')
    with open(path, 'wb') as file:
        file.write(after)
    keep(True)
elif command == 'is':
    sys.exit(1 if compare(rest[0]) else 0)
else:
    sys.exit(__doc__)
