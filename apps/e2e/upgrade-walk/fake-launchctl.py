#!/usr/bin/python3
"""Stands in for /bin/launchctl when broker.py and run.sh are tried (probe-check.py, run-check.py): starts nothing and
talks to nobody. In the folder it is copied to it notes every call (calls.jsonl) and which labels are loaded (loaded/).
bootout answers at once and the job is gone a moment later, as with launchd. How long things take is in seconds.json."""

import json
import os
import plistlib
import sys
import time

WORK = os.path.dirname(os.path.realpath(__file__))
LOADED = WORK + '/loaded'
args = sys.argv[1:]
with open(WORK + '/seconds.json') as file:
    seconds = json.load(file)


def note(**more):
    with open(WORK + '/calls.jsonl', 'a') as out:
        out.write(json.dumps({'args': args, **more}) + '\n')


def is_loaded(label):
    at = f'{LOADED}/{label}'
    if not os.path.exists(at):
        return False
    with open(at) as file:
        gone = json.load(file).get('gone')
    if gone and time.time() > gone:
        os.remove(at)
        return False
    return True


if args[0] == 'bootstrap':
    with open(args[2], 'rb') as file:
        job = plistlib.load(file)
    note()
    time.sleep(seconds['bootstrap'])
    if is_loaded(job['Label']):
        sys.exit(5)
    program = job['ProgramArguments']
    profile = program[program.index('-f') + 1]
    with open(f'{LOADED}/{job["Label"]}', 'w') as out:
        json.dump({'profile': profile}, out)
    sys.exit(0)
label = args[-1].rsplit('/', 1)[1]
if not is_loaded(label):
    note()
    sys.exit(3 if args[0] == 'bootout' else 113)
with open(f'{LOADED}/{label}') as file:
    state = json.load(file)
note(profile_there=os.path.exists(state['profile']))
if args[0] == 'bootout' and 'gone' not in state:
    with open(f'{LOADED}/{label}', 'w') as out:
        json.dump({**state, 'gone': time.time() + seconds['gone']}, out)
if args[0] == 'print':
    print(args[-1] + ' = {\n\tpath = (the probe)\n\tstate = running\n\tprogram = /usr/bin/sandbox-exec\n\truns = 2')
    print('\tpid = 4242\n\tlast exit code = 9\n}')
