#!/usr/bin/python3
"""broker.py <profile> <account home> <worktree>: the only thing in the probe that reaches the real launchd. It runs
outside the sandbox, started by run.sh --launchd, and does for the walkthrough's host in /private/tmp/vb-w3 what
launchctl would, over a socket (client: launchctl-client.py). Everything else, the jobs it loads too, is in the sandbox.

It does not begin but on the test machine: a Mac that somebody works on is not the place to try the real launchd.

Why live cannot be reached through it:
- launchctl() below is the one place that starts /bin/launchctl. It takes four verbs, and only the three labels of
  PROBE, which are written here and none of which is live's. What the host calls com.vibench.server is
  dev.vibench.p3a-probe.server here; no text of a request ever becomes a label.
- a plist is not passed on: a new one is written from its values, with the probe's label, into a folder the sandbox may
  not write. Its program is always sandbox-exec with the profile of this run and `--`, then a program of the host's own
  folder: nothing of a request is read as an option of sandbox-exec.
- launchd itself, which is not in the sandbox, opens no file the sandbox can put a link in the place of: the job opens
  its own log, from inside.
- enable and disable, which launchd remembers, are answered and not done.

It ends when its standard input does, also when run.sh was killed, or on SIGTERM, SIGINT or SIGHUP. Then it takes no more
requests, and the three jobs are booted out: the updater first, which starts the other two. Only SIGKILL leaves them:
  for name in updater dispatcher server; do launchctl bootout gui/$(id -u)/dev.vibench.p3a-probe.$name; done"""

import json
import os
import plistlib
import re
import select
import signal
import socket
import subprocess
import sys
import threading
import time

HOST = '/private/tmp/vb-w3'
SOCKET = HOST + '/launchd.sock'
HERE = os.path.dirname(os.path.realpath(__file__))
PLISTS = HERE + '/launchd-probe'
PROBE = {
    'com.vibench.updater': 'dev.vibench.p3a-probe.updater',
    'com.vibench.dispatcher': 'dev.vibench.p3a-probe.dispatcher',
    'com.vibench.server': 'dev.vibench.p3a-probe.server',
}
DOMAIN = f'gui/{os.getuid()}'
# A recording stand-in when the broker itself is tried (probe-check.py, run-check.py); never set by run.sh.
LAUNCHCTL = os.environ.get('BROKER_LAUNCHCTL', '/bin/launchctl')
SIGNALS = ('SIGKILL', 'SIGTERM')
NOT_LOADED = 113
# Longer than the longest ExitTimeOut of the three (server: 30 s).
GONE_SECONDS = 40

profile, account, worktree = sys.argv[1:4]
# Made by scripts/remote-test-host.sh, on the machine that the root test commands use. There is no other way to say yes.
TEST_MACHINE = account + '/vibench-remote/repo.git'
jobs = {}
lock = threading.Lock()
stopping = False


def launchctl(verb, name, signal=None):
    """The real one. `name` is a key of PROBE: anything else raises before a process is started."""
    label = PROBE[name]
    if verb == 'bootstrap':
        args = ['bootstrap', DOMAIN, f'{PLISTS}/{label}.plist']
        with open(args[2], 'rb') as file:
            job = plistlib.load(file)
        if job['Label'] != label or job['ProgramArguments'][0] != '/usr/bin/sandbox-exec':
            raise ValueError('not a job of the probe')
    elif verb in ('bootout', 'print'):
        args = [verb, f'{DOMAIN}/{label}']
    elif verb == 'kill' and signal in SIGNALS:
        args = ['kill', signal, f'{DOMAIN}/{label}']
    else:
        raise ValueError(f'the probe does not {verb}')
    if verb != 'print':
        print(f'{time.strftime("%T")} launchctl {" ".join(args)}', flush=True)
    result = subprocess.run([LAUNCHCTL, *args], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if result.returncode and verb != 'print':
        print(f'  → {result.returncode} {result.stderr.strip()}', flush=True)
    return result


def loaded(name):
    """What launchd does not say is taken for loaded."""
    return launchctl('print', name).returncode != NOT_LOADED


def of_host(path):
    """The real path of what is in the host's folder. Only a whole path: neither an option nor relative to somewhere."""
    if not isinstance(path, str) or not os.path.isabs(path):
        raise ValueError(f'{path!r} is not a whole path')
    real = os.path.realpath(path)
    if not real.startswith(HOST + '/'):
        raise ValueError(f'{path} is not in {HOST}')
    return real


KEPT = ('ProcessType', 'RunAtLoad', 'KeepAlive', 'ThrottleInterval', 'ExitTimeOut')
KEPT += ('LimitLoadToSessionType', 'AbandonProcessGroup')
SAID = ('Label', 'ProgramArguments', 'WorkingDirectory', 'EnvironmentVariables', 'StandardOutPath', 'StandardErrorPath')
# Names the App of live: launchd is not told that the probe's job belongs to it.
DROPPED = ('AssociatedBundleIdentifiers',)
# Opens the log in the sandbox, then becomes the program: the same process.
INTO_LOG = ['/bin/sh', '-c', 'exec "$@" >> "$0" 2>&1']


def bootstrap(path):
    with open(of_host(path), 'rb') as file:
        asked = plistlib.load(file)
    name = asked['Label']
    label = PROBE[name]
    unknown = set(asked) - set(KEPT) - set(SAID) - set(DROPPED)
    if unknown:
        raise ValueError(f'the probe does not know {unknown}')
    program = asked['ProgramArguments']
    if not isinstance(program, list) or not program or not all(isinstance(arg, str) for arg in program):
        raise ValueError('ProgramArguments is not a list of texts')
    if asked['StandardOutPath'] != asked['StandardErrorPath']:
        raise ValueError('the probe knows jobs with one log only')
    sandbox = ['/usr/bin/sandbox-exec', '-D', f'ACCOUNT={account}', '-D', f'WORKTREE={worktree}']
    sandbox += ['-D', f'SANDBOX={HERE}', '-f', profile, '--']
    env = {
        **asked['EnvironmentVariables'],
        'TMPDIR': HOST + '/tmp',
        'USER': os.environ['USER'],
        'VIBENCH_LAUNCHCTL': HERE + '/launchctl-client.py',
    }
    os.makedirs(PLISTS, exist_ok=True)
    job = {
        'Label': label,
        'ProgramArguments': [*sandbox, *INTO_LOG, of_host(asked['StandardOutPath']), of_host(program[0]), *program[1:]],
        'WorkingDirectory': of_host(asked['WorkingDirectory']),
        'EnvironmentVariables': env,
        # What sandbox-exec says when it does not start the program; shown by clean().
        'StandardOutPath': f'{PLISTS}/{label}.err',
        'StandardErrorPath': f'{PLISTS}/{label}.err',
        **{key: asked[key] for key in KEPT if key in asked},
    }
    with open(f'{PLISTS}/{label}.plist', 'wb') as file:
        plistlib.dump(job, file)
    result = launchctl('bootstrap', name)
    if result.returncode == 0:
        jobs[name] = {'path': path, 'program': program, 'env': asked['EnvironmentVariables']}
    return result.returncode, '', result.stderr


def told(name):
    """What launchd says of the job, in the words the host used for it."""
    result = launchctl('print', name)
    if result.returncode or name not in jobs:
        return NOT_LOADED, '', result.stderr
    job = jobs[name]
    lines = [f'{DOMAIN}/{name} = {{', f'\tpath = {job["path"]}']
    for key in ('state', 'runs', 'pid', 'last exit code'):
        found = re.search(rf'^\t{key} = (.*)$', result.stdout, re.M)
        if found:
            lines.append(f'\t{key} = {found[1]}')
    lines += [f'\tprogram = {job["program"][0]}', '\targuments = {', *(f'\t\t{arg}' for arg in job['program']), '\t}']
    lines += ['\tenvironment = {', *(f'\t\t{key} => {value}' for key, value in job['env'].items()), '\t}', '}']
    return 0, '\n'.join(lines) + '\n', ''


def answer(args):
    verb = args[0]
    if verb == 'bootstrap':
        return bootstrap(args[2])
    if verb in ('enable', 'disable'):
        return 0, '', ''
    if verb == 'print-disabled':
        return 0, 'disabled services = {\n}\n', ''
    name = args[-1].rsplit('/', 1)[1]
    if verb == 'print':
        return told(name)
    result = launchctl(verb, name, *args[1:-1])
    return result.returncode, result.stdout, result.stderr


def reply(line):
    # One at a time, and none once the cleaning up has begun: what is loaded then would stay.
    with lock:
        if stopping:
            return 64, '', 'broker.py: 正在收尾，不再接请求\n'
        try:
            return answer(json.loads(line))
        except Exception as error:  # a refusal is an answer, the broker goes on
            print(f'refused: {error!r}', flush=True)
            return 64, '', f'broker.py: {error!r}\n'


def serve(client):
    with client, client.makefile('rw') as stream:
        stream.write(json.dumps(reply(stream.readline())) + '\n')


def listen(listener):
    while True:
        try:
            client, _ = listener.accept()
        except OSError:  # closed by clean()
            return
        threading.Thread(target=serve, args=(client,), daemon=True).start()


def clean(listener):
    global stopping
    # Waits for the request under way, whose job is then booted out like the others.
    with lock:
        stopping = True
    listener.close()
    if os.path.exists(SOCKET):
        os.remove(SOCKET)
    for name in PROBE:
        until = time.time() + GONE_SECONDS
        while loaded(name) and time.time() < until:
            # Asked again while it is ending, launchd only says so.
            launchctl('bootout', name)
            time.sleep(0.5)
    left = [PROBE[name] for name in PROBE if loaded(name)]
    for label in PROBE.values():
        said = f'{PLISTS}/{label}.err'
        if os.path.exists(said):
            with open(said, errors='replace') as file:
                text = file.read().strip()
            if text:
                print(f'{label} before its log was open: {text}', flush=True)
            os.remove(said)
        if os.path.exists(f'{PLISTS}/{label}.plist'):
            os.remove(f'{PLISTS}/{label}.plist')
    print(f'!!! still loaded: {left}' if left else 'nothing of the probe is loaded', flush=True)
    return 1 if left else 0


def until_told(wake):
    """The end of standard input, or a signal, which comes in through `wake`."""
    while True:
        ready = select.select([0, wake], [], [])[0]
        if wake in ready or (0 in ready and not os.read(0, 4096)):
            return


# A signal for the group of run.sh is for run.sh, which closes our standard input when it has stopped the command.
if os.getpgrp() != os.getpid():
    os.setsid()
wake, waker = os.pipe()
os.set_blocking(waker, False)
signal.set_wakeup_fd(waker)
for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    # Also while cleaning up: that goes on to its end.
    signal.signal(number, lambda *_: None)

# By the file, not its name: a link to it, other letters, or a bare name that PATH finds are the real one too.
real = not os.path.isabs(LAUNCHCTL) or os.path.samefile(LAUNCHCTL, '/bin/launchctl')
if real and not os.path.isdir(TEST_MACHINE):
    sys.exit(f'broker.py: 真实的 launchd 只在测试机上用，这台不是（没有 {TEST_MACHINE}）。什么都没有做')
if any(loaded(name) for name in PROBE):
    sys.exit('broker.py: 上次的探针任务还在 launchd 里，先清掉')
os.makedirs(HOST, exist_ok=True)
if os.path.exists(SOCKET):
    os.remove(SOCKET)
listener = socket.socket(socket.AF_UNIX)
listener.bind(SOCKET)
listener.listen(16)
threading.Thread(target=listen, args=(listener,), daemon=True).start()
print(f'ready {LAUNCHCTL}', flush=True)
until_told(wake)
sys.exit(clean(listener))
