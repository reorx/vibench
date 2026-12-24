#!/usr/bin/python3
"""run-check.py [folder]: what `run.sh --launchd` of `folder` (this one) leaves behind when it ends or is ended. Outside of
the sandbox, which run.sh sets up itself; launchd is not touched: a recording program stands in for /bin/launchctl
(fake-launchctl.py, by BROKER_LAUNCHCTL), and the command that is run asks for nothing unless the broker says it uses that one.

Each case loads the updater and the Server, then ends run.sh in its way. After it no job may be left, no plist, no socket
and no process of the run; and while a job was there, so was the profile launchd starts it with."""

import json
import os
import shutil
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.realpath(__file__))
TRIED = os.path.realpath(sys.argv[1]) if len(sys.argv) > 1 else HERE
HOST = '/private/tmp/vb-w3'
WORK = os.path.realpath(HERE + '/../../../tmp/upgrade-walk') + '/run-check'
FAKE = WORK + '/launchctl'
if os.path.exists(HOST):
    sys.exit(f'{HOST} is there already: this check wants it for itself')
shutil.rmtree(WORK, ignore_errors=True)
os.makedirs(WORK + '/loaded')
shutil.copy(HERE + '/fake-launchctl.py', FAKE)
with open(WORK + '/seconds.json', 'w') as out:
    json.dump({'bootstrap': 0, 'gone': 1}, out)

# Runs in the sandbox: loads two jobs, says so, and stays; a child in the background is there to be ended with it.
INSIDE = f"""
import json, os, plistlib, subprocess, sys, time
if not any(line.strip() == 'ready {FAKE}' or (line.strip() == 'ready' and {TRIED != HERE!r}) for line in open({TRIED!r} + '/broker.log')):
    sys.exit('this is not the stand-in')
home = {HOST!r} + '/home/.vibench'
os.makedirs(home + '/bin', exist_ok=True)
open(home + '/bin/vibench', 'w').close()
for name in ('server', 'updater'):
    path = f'{{home}}/{{name}}.plist'
    with open(path, 'wb') as out:
        plistlib.dump({{
            'Label': 'com.vibench.' + name, 'ProgramArguments': [home + '/bin/vibench'], 'WorkingDirectory': home,
            'EnvironmentVariables': {{}}, 'StandardOutPath': home + '/log', 'StandardErrorPath': home + '/log',
        }}, out)
    subprocess.run([{TRIED!r} + '/launchctl-client.py', 'bootstrap', 'gui/0', path], check=True)
child = subprocess.Popen(['/bin/sleep', '100'])
with open({WORK!r} + '/inside', 'w') as out:
    out.write(f'{{os.getpid()}} {{child.pid}}')
time.sleep(float(sys.argv[1]))
child.kill()
sys.exit(7)
"""

bad = 0


def check(what, right):
    global bad
    bad += not right
    print(('  ✓ ' if right else '  ✗ ') + what, flush=True)


def alive(pid):
    state = subprocess.run(['/bin/ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith('Z')


def until(seconds, true):
    end = time.time() + seconds
    while not true() and time.time() < end:
        time.sleep(0.1)
    return true()


def loaded():
    """Asked as the broker asks, so that what was booted out goes away."""
    for name in os.listdir(WORK + '/loaded'):
        subprocess.run([FAKE, 'print', f'gui/0/{name}'], capture_output=True)
    return os.listdir(WORK + '/loaded')


def profiles():
    return {name for name in os.listdir('/private/tmp') if name.startswith('vb-sbx-')}


def case(what, end, code, seconds=60, reader=True):
    print(f'-- {what}')
    for name in ('inside', 'calls.jsonl'):
        if os.path.exists(f'{WORK}/{name}'):
            os.remove(f'{WORK}/{name}')
    before = profiles()
    # A file: what outlives a killed run.sh would keep a pipe open. Without a reader: the pipe of a `| tee` that ended.
    reads, out = (None, os.open(WORK + '/said', os.O_CREAT | os.O_TRUNC | os.O_WRONLY)) if reader else os.pipe()
    run = subprocess.Popen(
        [TRIED + '/run.sh', '--launchd', '/usr/bin/python3', '-c', INSIDE, str(seconds)],
        env={**os.environ, 'BROKER_LAUNCHCTL': FAKE},
        stdin=subprocess.DEVNULL,
        stdout=out,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    os.close(out)
    if not until(20, lambda: os.path.exists(WORK + '/inside') and os.path.getsize(WORK + '/inside') > 0):
        run.kill()
        run.wait()
        return check('two jobs are loaded' + (f': {open(WORK + "/said").read()}' if reader else ''), False)
    check('two jobs are loaded', len(loaded()) == 2)
    with open(WORK + '/inside') as file:
        inside = file.read().split()
    begun = time.time()
    if reads:
        os.close(reads)
    end(run)
    try:
        run.wait(timeout=60)
    except subprocess.TimeoutExpired:
        run.kill()
        run.wait()
    said = open(WORK + '/said').read() if reader else ''
    took = time.time() - begun
    check(f'run.sh ends with {code} ({run.returncode}, after {took:.1f} s)', run.returncode == code)
    # Killed, it does not wait for the broker.
    check('no job is left', until(15 if code == -9 else 0, lambda: not loaded()))
    plists = TRIED + '/launchd-probe'
    tidy = lambda: not (os.path.exists(HOST + '/launchd.sock') or (os.path.exists(plists) and os.listdir(plists)))
    check('no plist and no socket is left', until(5 if code == -9 else 0, tidy))
    with open(WORK + '/calls.jsonl') as file:
        calls = [json.loads(line) for line in file]
    check('while a job was there, so was the profile', all(call.get('profile_there', True) for call in calls))
    gone = False
    if code == -9:
        # Nobody is there to end it: it is in the sandbox and has nobody left to ask. Ended below, by its pid.
        check('the command can load nothing any more', not os.path.exists(HOST + '/launchd.sock'))
    else:
        gone = until(1, lambda: not any(alive(pid) for pid in inside))
        check('the command and its child are gone', gone)
        check('its profile and its HOME are gone', profiles() <= before)
        if reader:
            check('live was compared', 'live 没有变' in said)
    for pid in map(int, inside):
        if not gone and alive(pid):
            os.kill(pid, signal.SIGKILL)
    for name in profiles() - before:
        path = f'/private/tmp/{name}'
        shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    # For the next case, also after one that failed.
    for folder in (WORK + '/loaded', plists):
        shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(WORK + '/loaded')
    if os.path.exists(HOST + '/launchd.sock'):
        os.remove(HOST + '/launchd.sock')


case('the command ends by itself', lambda run: None, 7, seconds=1)
for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    case(f'{number.name} to run.sh alone', lambda run, number=number: run.send_signal(number), 143)
case('SIGTERM to the whole group, as when a terminal is closed', lambda run: os.killpg(run.pid, signal.SIGTERM), 143)


case('SIGINT when nobody reads any more, as Ctrl-C with `| tee`', lambda run: run.send_signal(signal.SIGINT), 143, reader=False)


def twice(run):
    for _ in range(4):
        if run.poll() is None:
            os.killpg(run.pid, signal.SIGTERM)
        time.sleep(0.4)


case('SIGTERM again and again', twice, 143)
case('SIGKILL to the whole group', lambda run: os.killpg(run.pid, signal.SIGKILL), -9)

print('-- sandbox-exec takes nothing after -- for its own')
said = subprocess.run(
    ['/usr/bin/sandbox-exec', '-D', 'X=ours', '-p', '(version 1)(allow default)', '--', '/bin/echo', '-D', 'X=theirs'],
    capture_output=True,
    text=True,
)
check(said.stdout.strip(), said.stdout == '-D X=theirs\n')
shutil.rmtree(WORK)
shutil.rmtree(HOST, ignore_errors=True)
print(f'{bad} wrong')
sys.exit(1 if bad else 0)
