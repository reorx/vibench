#!/usr/bin/python3
"""probe-check.py [folder]: tries broker.py of `folder` (this one) without any launchd, before the user is asked to allow
the real one. In the sandbox: `run.sh /usr/bin/python3 <this file>`. A recording program stands in for /bin/launchctl
(fake-launchctl.py), and everything the broker would have started it with is checked. Exits with 1 when one thing is not
as expected. What a signal to run.sh does is tried by run-check.py."""

import json
import os
import plistlib
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.realpath(__file__))
TRIED = os.path.realpath(sys.argv[1]) if len(sys.argv) > 1 else HERE
HOST = '/private/tmp/vb-w3'
AGENTS = HOST + '/home/Library/LaunchAgents'
BIN = HOST + '/home/.vibench/bin'
WORK = os.path.realpath(HERE + '/../../../tmp/upgrade-walk') + '/probe-check'
# The broker writes its plists next to itself, where the sandbox may not write: here a copy of it does.
COPY = WORK + '/sandbox'
LOADED = WORK + '/loaded'
PLISTS = COPY + '/launchd-probe'
SERVER, DISPATCHER, UPDATER = (f'dev.vibench.p3a-probe.{name}' for name in ('server', 'dispatcher', 'updater'))
if os.path.exists(HOST):
    sys.exit(f'{HOST} is there already: this check wants it for itself')
shutil.rmtree(WORK, ignore_errors=True)
for folder in (COPY, LOADED, BIN, AGENTS):
    os.makedirs(folder)
for name in ('broker.py', 'launchctl-client.py'):
    shutil.copy(f'{TRIED}/{name}', COPY)
shutil.copy(HERE + '/fake-launchctl.py', WORK + '/launchctl')

bad = 0


def check(what, right):
    global bad
    bad += not right
    print(('  ✓ ' if right else '  ✗ ') + what, flush=True)


def takes(bootstrap=0.0, gone=0.0):
    with open(WORK + '/seconds.json', 'w') as out:
        json.dump({'bootstrap': bootstrap, 'gone': gone}, out)


def calls():
    if not os.path.exists(WORK + '/calls.jsonl'):
        return []
    with open(WORK + '/calls.jsonl') as file:
        return [json.loads(line)['args'] for line in file]


def ask(*args):
    return subprocess.run([COPY + '/launchctl-client.py', *args], capture_output=True, text=True, timeout=20)


def plist(name, file=None, **more):
    path = f'{AGENTS}/{file or name}.plist'
    job = {
        'Label': name,
        'ProgramArguments': [BIN + '/vibench', 'service-run', 'server'],
        'WorkingDirectory': HOST + '/home/.vibench',
        'EnvironmentVariables': {'HOME': HOST + '/home', 'PATH': '/usr/bin:/bin'},
        'KeepAlive': {'SuccessfulExit': False},
        'StandardOutPath': HOST + '/home/.vibench/log',
        'StandardErrorPath': HOST + '/home/.vibench/log',
        **more,
    }
    with open(path, 'wb') as out:
        plistlib.dump(job, out)
    return path


def broker(launchctl=WORK + '/launchctl', account='/Users/somebody'):
    child = subprocess.Popen(
        [COPY + '/broker.py', '/private/tmp/the-profile', account, '/the/worktree'],
        env={**os.environ, **({'BROKER_LAUNCHCTL': launchctl} if launchctl else {})},
        # As when it is started from inside the host's folder: a relative path would then be one of the host's.
        cwd=HOST,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    said = ''
    while 'ready' not in said:
        line = child.stdout.readline()
        if not line:
            break
        said += line
    return child, said


def ended(child, seconds=30):
    """Its exit code; None when it does not end, and then it is killed."""
    try:
        return child.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
        return None


def clean(what, child):
    code = ended(child)
    left = os.listdir(LOADED)
    check(f'{what}: ends with 0 ({code})', code == 0)
    check(f'{what}: no job is left {left or ""}', left == [])
    kept = os.path.exists(PLISTS) and os.listdir(PLISTS)
    check(f'{what}: the plists and the socket are gone', not kept and not os.path.exists(HOST + '/launchd.sock'))
    # For the next case, also after one that failed.
    for folder in (LOADED, PLISTS):
        shutil.rmtree(folder, ignore_errors=True)
        os.makedirs(folder)


def load(*names):
    for name in names:
        answer = ask('bootstrap', real, plist(name))
        if answer.returncode:
            check(f'{name} is loaded {answer.stderr}', False)


takes()
real = f'gui/{os.getuid()}'
print('-- the real launchd: on the test machine alone')
# Nothing in the sandbox may start /bin/launchctl: also a broker that does not refuse gets no further.
os.symlink('/bin/launchctl', WORK + '/link')
for what, launchctl in (
    ('not told of a stand-in', None),
    ('told of the real one', '/bin/launchctl'),
    ('of a link to it', WORK + '/link'),
    ('of its name alone, for PATH to find', 'launchctl'),
    ('of it in other letters', '/BIN/launchctl'),
):
    child, said = broker(launchctl)
    child.stdin.close()
    check(f'{what}: it does not begin', ended(child) not in (0, None) and 'ready' not in said and '只在测试机上' in said)
os.makedirs(WORK + '/test-machine/vibench-remote/repo.git')
child, said = broker(None, WORK + '/test-machine')
child.stdin.close()
check('there it goes on, to what the sandbox refuses', ended(child) not in (0, None) and "not permitted: '/bin/launchctl'" in said)
child, _ = broker()
print('-- what live has is out of reach')
check('print of an unloaded server says so', ask('print', f'{real}/com.vibench.server').returncode == 113)
for label in ('com.apple.Dock', SERVER, 'com.vibench.permission-probe', 'com.vibench.ops.telegram-relay', 'x'):
    check(f'{label}: refused', ask('bootout', f'{real}/{label}').returncode == 64)
for verb in ('kickstart', 'remove', 'unload', 'asuser', 'reboot'):
    check(f'{verb}: refused', ask(verb, f'{real}/com.vibench.server').returncode == 64)
check('SIGSTOP: refused', ask('kill', 'SIGSTOP', f'{real}/com.vibench.updater').returncode == 64)
before = len(calls())
check('enable and disable: answered', ask('enable', f'{real}/com.vibench.server').returncode == 0)
check('… and not passed on', len(calls()) == before)


def refused(what, **more):
    check(f'{what}: refused', ask('bootstrap', real, plist('com.vibench.server', **more)).returncode == 64)


print('-- a plist is written anew')
refused('a program outside the host', ProgramArguments=['/bin/echo'])
refused('a log outside the host', StandardOutPath='/private/tmp/x', StandardErrorPath='/private/tmp/x')
refused('an unknown key', MachServices={'x': True})
refused('no program', ProgramArguments=[])
refused('a program that is no text', ProgramArguments=[7])
refused('a text for a program', ProgramArguments=BIN + '/vibench')
check('another label: refused', ask('bootstrap', real, plist('com.vibench.other')).returncode == 64)
os.symlink('/bin/echo', BIN + '/link')
refused('a link that leads outside', ProgramArguments=[BIN + '/link'])
# Read as options they would come after ours, and the last -D is the one that holds.
for option in ('-p', '-D', '--'):
    with open(f'{HOST}/{option}', 'w'):
        refused(f'the program {option}, there in the folder it runs in', ProgramArguments=[option, 'ACCOUNT=/', '/bin/echo'])
path = plist('com.vibench.server', ProgramArguments=[BIN + '/vibench', '-D', 'SANDBOX=/'])
answer = ask('bootstrap', real, path)
check(f'the host’s own server: loaded {answer.stderr}', answer.returncode == 0)
with open(f'{PLISTS}/{SERVER}.plist', 'rb') as file:
    job = plistlib.load(file)
program = job['ProgramArguments']
check('under the probe’s label', job['Label'] == SERVER)
check('in the sandbox', program[0] == '/usr/bin/sandbox-exec' and '/private/tmp/the-profile' in program)
end = program.index('--') if '--' in program else 0
check('its arguments come after --', end > 0 and program[end - 2] == '-f' and program[-2:] == ['-D', 'SANDBOX=/'])
check('KeepAlive as asked', job['KeepAlive'] == {'SuccessfulExit': False})
check('its children ask the broker too', job['EnvironmentVariables']['VIBENCH_LAUNCHCTL'].endswith('/launchctl-client.py'))
said = ask('print', f'{real}/com.vibench.server').stdout
check('print names it as the host does', f'\tpath = {path}\n' in said and '/bin/vibench\n' in said and '\tpid = 4242\n' in said)
check('… and not the sandbox', 'sandbox-exec' not in said and 'VIBENCH_LAUNCHCTL' not in said)
check('kill goes to the job', ask('kill', 'SIGKILL', f'{real}/com.vibench.server').returncode == 0)
answer = ask('bootstrap', real, plist('com.vibench.dispatcher', AssociatedBundleIdentifiers=['dev.vibench.host']))
check(f'the Dispatcher of a version with the App: loaded {answer.stderr}', answer.returncode == 0)
if answer.returncode == 0:
    with open(f'{PLISTS}/{DISPATCHER}.plist', 'rb') as file:
        check('… and launchd is not told of live’s App', b'dev.vibench.host' not in file.read())

print('-- the log, which the job opens itself')
logs = [job['StandardOutPath'], job['StandardErrorPath']]
check('launchd opens only what the sandbox may not write', all(log.startswith(PLISTS + '/') for log in logs))
with open(BIN + '/vibench', 'w') as file:
    file.write('#!/bin/sh\necho "$$ $*"\necho "to stderr" >&2\n')
os.chmod(BIN + '/vibench', 0o755)
LOG = HOST + '/home/.vibench/log'
started = subprocess.Popen(program[end + 1 :] if end else ['/usr/bin/false'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
started.wait()
text = open(LOG).read() if os.path.exists(LOG) else ''
check('the program is the process launchd started, and writes there', text == f'{started.pid} -D SANDBOX=/\nto stderr\n')
account = subprocess.run(['/usr/bin/id', '-P'], capture_output=True, text=True).stdout.split(':')[8]
outside = account + '/.vibench-canary-log'
if os.path.exists(LOG):
    os.remove(LOG)
os.symlink(outside, LOG)
code = subprocess.run(program[end + 1 :] if end else ['/usr/bin/true'], capture_output=True).returncode
check('a link to somewhere else in its place: the job does not start', code != 0 and not os.path.lexists(outside))
os.remove(LOG)
child.stdin.close()
clean('the end of its input', child)

print('-- a signal ends it as well')
for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    child, _ = broker()
    load('com.vibench.server', 'com.vibench.updater')
    child.send_signal(number)
    clean(number.name, child)
takes(gone=1.0)
child, _ = broker()
load('com.vibench.server', 'com.vibench.updater')
child.stdin.close()
for _ in range(3):
    time.sleep(0.3)
    child.send_signal(signal.SIGTERM)
clean('SIGTERM three times while it cleans up', child)

print('-- a job that is asked for while it cleans up')
child, _ = broker()
load('com.vibench.server', 'com.vibench.dispatcher', 'com.vibench.updater')
# As the updater does it, which is starting the services when the end comes: over and over, and one that has got in already.
early = socket.socket(socket.AF_UNIX)
early.connect(HOST + '/launchd.sock')
paths = [plist('com.vibench.server', file='again'), plist('com.vibench.dispatcher', file='again-too')]
over = threading.Event()
codes = []


def again():
    while not over.is_set():
        for path in paths:
            codes.append(ask('bootstrap', real, path).returncode)


asking = threading.Thread(target=again)
before = len(calls())
child.stdin.close()
asking.start()
time.sleep(0.5)
early.sendall((json.dumps(['bootstrap', real, paths[0]]) + '\n').encode())
code = ended(child)
over.set()
asking.join()
early.close()
order = [call[-1].rsplit('.', 1)[1] for call in calls()[before:] if call[0] == 'bootout']
check(f'the updater goes first, then the Dispatcher, then the Server ({" ".join(order)})', list(dict.fromkeys(order)) == ['updater', 'dispatcher', 'server'])
check(f'{len(codes)} requests, none is taken', codes and 0 not in codes)
clean('asked all the time', child)

takes(bootstrap=1.0)
child, _ = broker()
late = threading.Thread(target=ask, args=('bootstrap', real, plist('com.vibench.server')))
late.start()
until = time.time() + 5
before = len(calls())
while not any(call[0] == 'bootstrap' for call in calls()[before:]) and time.time() < until:
    time.sleep(0.02)
child.stdin.close()
late.join()
clean('launchd was loading one just then', child)
takes()

child, _ = broker()
silent = socket.socket(socket.AF_UNIX)
silent.connect(HOST + '/launchd.sock')
try:
    check('one that connects and says nothing keeps nobody waiting', ask('print-disabled', real).returncode == 0)
except subprocess.TimeoutExpired:
    check('one that connects and says nothing keeps nobody waiting', False)
child.stdin.close()
clean('with that one still there', child)
silent.close()

with open(f'{LOADED}/{UPDATER}', 'w') as out:
    json.dump({'profile': '/'}, out)
child, said = broker()
child.stdin.close()
check('a job left from before: it does not begin', ended(child) not in (0, None) and 'ready' not in said)

print('-- all that would have reached launchd')
every = calls()
labels = {re.sub(r'\.plist$', '', arg.rsplit('/', 1)[1]) for call in every for arg in call[1:] if '/' in arg and arg != real}
print('  ', len(every), 'calls:', sorted({call[0] for call in every}), sorted(labels))
check('only the three labels of the probe', labels == {SERVER, DISPATCHER, UPDATER})
check('no text of live’s', not any('com.vibench' in arg for call in every for arg in call))
shutil.rmtree(HOST)
shutil.rmtree(WORK)
print(f'{bad} wrong')
sys.exit(1 if bad else 0)
