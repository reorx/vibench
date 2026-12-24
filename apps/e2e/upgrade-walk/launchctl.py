#!/usr/bin/python3
"""The stand-in for /bin/launchctl (VIBENCH_LAUNCHCTL) of the walkthrough's host. It really runs the jobs: one
supervisor per job starts the program with the plist's environment and does what launchd does with it:
- KeepAlive true: started again whenever it ends; {SuccessfulExit: false}: only when it did not end with 0, and it stays
  loaded, not running; ThrottleInterval seconds lie between two starts;
- what is left in the program's process group ends with it (AbandonProcessGroup false);
- bootout: SIGTERM to the program alone, SIGKILL after ExitTimeOut.

It does nothing unless it runs in the sandbox (/bin/launchctl cannot be started). The jobs get VIBENCH_LAUNCHCTL, so what
they start in turn finds it as well. Its state is in a fixed folder: no second variable that can be lost on the way."""

import json
import os
import plistlib
import signal
import subprocess
import sys
import time

HOST = '/private/tmp/vb-w3'
STATE = HOST + '/launchd'

try:
    subprocess.run(['/bin/launchctl', 'version'], capture_output=True)
except PermissionError:
    pass
else:
    sys.exit('launchctl.py: 不在沙箱里，什么都没有做。用同目录的 run.sh 运行')


def started(pid):
    out = subprocess.run(['/bin/ps', '-o', 'lstart=', '-p', str(pid)], capture_output=True, text=True).stdout.strip()
    return out or None


def state_of(label):
    try:
        with open(f'{STATE}/{label}.json') as file:
            state = json.load(file)
    except FileNotFoundError:
        return None
    return state if started(state['supervisor']) == state['since'] else None


def supervise(plist, label):
    with open(plist, 'rb') as file:
        job = plistlib.load(file)
    log = open(job['StandardOutPath'], 'ab')
    env = {
        **job['EnvironmentVariables'],
        'TMPDIR': HOST + '/tmp',
        'USER': os.environ.get('USER', ''),
        'VIBENCH_LAUNCHCTL': os.path.abspath(__file__),
    }
    file = f'{STATE}/{label}.json'
    keep = job.get('KeepAlive', False)
    me = {'supervisor': os.getpid(), 'since': started(os.getpid())}
    me |= {'plist': plist, 'program': job['ProgramArguments'], 'env': job['EnvironmentVariables']}
    stop_at = None

    def stop(*_):
        nonlocal stop_at
        stop_at = time.time()

    def tell(**now):
        with open(file + '.tmp', 'w') as out:
            json.dump({**me, **now}, out)
        os.replace(file + '.tmp', file)

    signal.signal(signal.SIGTERM, stop)
    runs = 0
    while stop_at is None:
        runs += 1
        begun = time.time()
        child = subprocess.Popen(
            job['ProgramArguments'],
            cwd=job['WorkingDirectory'],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            start_new_session=True,
        )
        tell(pid=child.pid, runs=runs)
        asked = False
        while child.poll() is None:
            if stop_at is not None:
                if not asked:
                    child.send_signal(signal.SIGTERM)
                asked = True
                if time.time() - stop_at > job.get('ExitTimeOut', 5):
                    child.kill()
            time.sleep(0.05)
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
        tell(pid=None, runs=runs, code=child.returncode)
        again = keep is True or (isinstance(keep, dict) and child.returncode != 0)
        until = begun + job.get('ThrottleInterval', 10)
        while stop_at is None and (not again or time.time() < until):
            time.sleep(0.05)
    os.remove(file)


verb, *args = sys.argv[1:]
if verb == 'bootstrap':
    path = args[1]
    if not path.startswith(HOST + '/'):
        sys.exit('Bootstrap failed: the plist is not of the walkthrough’s host')
    with open(path, 'rb') as file:
        name = plistlib.load(file)['Label']
    if state_of(name):
        sys.exit('Bootstrap failed: 5: Input/output error')
    os.makedirs(STATE, exist_ok=True)
    if os.fork() == 0:
        os.setsid()
        null = os.open('/dev/null', os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        supervise(path, name)
        os._exit(0)
    while not state_of(name):
        time.sleep(0.05)
elif verb in ('bootout', 'print', 'kill'):
    state = state_of(args[-1].rsplit('/', 1)[1])
    if not state:
        sys.exit(3 if verb == 'bootout' else 113)
    if verb == 'bootout':
        os.kill(state['supervisor'], signal.SIGTERM)
    elif verb == 'kill':
        if not state['pid']:
            sys.exit(3)
        os.kill(state['pid'], getattr(signal, args[0]))
    else:
        lines = [
            f'{args[0]} = {{',
            f'\tpath = {state["plist"]}',
            f'\tstate = {"running" if state["pid"] else "not running"}',
            f'\tprogram = {state["program"][0]}',
        ]
        lines += ['\targuments = {', *(f'\t\t{arg}' for arg in state['program']), '\t}']
        lines += ['\tenvironment = {', *(f'\t\t{name} => {value}' for name, value in state['env'].items()), '\t}']
        lines += [f'\truns = {state["runs"]}']
        if state['pid']:
            lines += [f'\tpid = {state["pid"]}']
        if state.get('code') is not None:
            lines += [f'\tlast exit code = {state["code"]}']
        print('\n'.join([*lines, '}']))
elif verb == 'print-disabled':
    print('disabled services = {\n}')
elif verb not in ('enable', 'disable'):
    sys.exit(64)
