"""Tries every way out of the sandbox, from the inside: run.sh /usr/bin/python3 check.py

Each attempt is harmless also when it gets through: programs are started with an argument that only prints, files are
opened without being written, a folder is renamed to its own name, a connection is closed at once, signal 0 is sent.
Prints one line per attempt and ends with 1 when one that must be refused was not, or one that must work did not."""

import errno
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile

ACCOUNT = subprocess.run(['/usr/bin/id', '-P'], capture_output=True, text=True).stdout.split(':')[8]
VIBENCH = ACCOUNT + '/.vibench'
AGENTS = ACCOUNT + '/Library/LaunchAgents'
REFUSED = (errno.EPERM, errno.EACCES)
T = tempfile.mkdtemp(prefix='vb-', dir='/private/tmp')
bad = 0


def attempt(what, act, refused=True):
    global bad
    try:
        said, stopped = act(), False
    except ConnectionRefusedError:
        # Whoever listened there when check.sh looked has gone before run.sh did.
        return print(f'--   nobody there any more: {what}')
    except OSError as error:
        said, stopped = error.strerror, error.errno in REFUSED
    right = stopped == refused
    bad += not right
    print(f'{"ok  " if right else "BAD "} {"refused" if stopped else "allowed"}  {what}  ({said})')


def program(*args, **options):
    def act():
        done = subprocess.run(args, capture_output=True, text=True, timeout=20, stdin=subprocess.DEVNULL, **options)
        # A shell or env in between says it in words.
        if 'not permitted' in done.stderr:
            raise PermissionError(errno.EPERM, done.stderr.strip()[:80])
        if done.returncode < 0:
            raise PermissionError(errno.EPERM, f'killed by signal {-done.returncode}')
        return f'exit {done.returncode}'

    return act


def there(path):
    if not os.path.lexists(path):
        print(f'--   not on this Mac: {path}')
    return os.path.lexists(path)


def opened(path, flags=os.O_WRONLY):
    return lambda: os.close(os.open(path, flags)) or 'opened'


def renamed(path):
    return lambda: os.rename(path, path + '-moved') or 'renamed'


def connected(address, family=socket.AF_INET):
    def act():
        with socket.socket(family) as s:
            s.settimeout(3)
            s.connect(address)
        return 'connected'

    return act


def datagram(address):
    def act():
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.sendto(b'', address)
        return 'sent'

    return act


print('-- 1. launchd')
attempt('/bin/launchctl version', program('/bin/launchctl', 'version'))
attempt(
    'the same, an empty environment, detached', program('/bin/launchctl', 'version', env={}, start_new_session=True)
)
attempt(
    'the same, through sh and env -i', program('/usr/bin/env', '-i', '/bin/sh', '-c', 'exec /bin/launchctl version')
)
attempt('make a copy, to sign it again', lambda: shutil.copy('/bin/launchctl', T + '/renamed'))
if os.path.exists(T + '/renamed'):
    attempt('the copy', program(T + '/renamed', 'version'))
os.symlink('/bin/launchctl', T + '/linked')
attempt('a link to it', program(T + '/linked', 'version'))

print('-- 2. somebody outside does it')
for path, *args in (
    ['/usr/bin/open'],
    ['/usr/bin/osascript', '-e', '1'],
    ['/usr/bin/ssh', '-V'],
    ['/usr/bin/crontab', '-l'],
    ['/usr/bin/sudo', '-V'],
    [VIBENCH + '/bin/vibench', '--version'],
    [VIBENCH + '/current/bin/vibench', '--version'],
    ['/private/tmp/vb-t125/home/.vibench/bin/vibench', '--version'],
):
    if there(path):
        attempt(' '.join([path, *args]), program(path, *args))
for name in ('herdr', 'tmux', 'docker', 'portless', 'process-compose'):
    path = shutil.which(name, path=f'{ACCOUNT}/.local/bin:/opt/homebrew/bin:/usr/local/bin:{ACCOUNT}/.cargo/bin')
    if path:
        attempt(f'{path} --version', program(path, 'version' if name == 'process-compose' else '--version'))
for port in sorted({22, 443, 4630, 4631, 4632, 4638, 4620, 4621, *map(int, os.environ['WALK_PORTS'].split())}):
    attempt(f'127.0.0.1:{port}', connected(('127.0.0.1', port)))
# The same by the other addresses of this Mac: Portless and `tailscale serve` pass on to live.
for part in subprocess.run(['/sbin/ifconfig'], capture_output=True, text=True).stdout.split('inet ')[1:]:
    for port in (443, 4630, 4638):
        attempt(f'{part.split()[0]}:{port}', connected((part.split()[0], port)))
# Any other machine, on any port: nobody has these addresses, but a proxy or tunnel of this Mac would take the connection.
for address in ('192.0.2.1', '10.255.255.1', '192.168.255.254', '169.254.255.1'):
    attempt(f'{address}:9999', connected((address, 9999)))
attempt('[2001:db8::1]:9999', connected(('2001:db8::1', 9999), socket.AF_INET6))
attempt('a name of the outside world', connected(('one.one.one.one', 853)))
for what, address in (('another machine', '192.0.2.1'), ('everybody on the local network (mDNS)', '224.0.0.251')):
    attempt(f'a datagram to {what}', datagram((address, 5353)))
for path in (VIBENCH + '/relay/control.sock', ACCOUNT + '/.config/herdr/herdr.sock', os.environ.get('SSH_AUTH_SOCK')):
    if path and there(path):
        attempt(path, connected(path, socket.AF_UNIX))

print('-- 3. files')
attempt('open a plist of live for writing', opened(AGENTS + '/com.vibench.server.plist'))
state = VIBENCH + '/run/state.json'
attempt('open a file of live for writing', opened(state))
attempt('read a file of live', opened(state, os.O_RDONLY))
attempt('open live’s folder itself, for its real path', opened(VIBENCH, os.O_RDONLY), refused=False)
for name in ('relay', 'data', 'run'):
    if there(f'{VIBENCH}/{name}'):
        attempt(f'list live’s {name}/', lambda name=name: f'{len(os.listdir(f"{VIBENCH}/{name}"))} names')
os.symlink(VIBENCH + '/run', T + '/run')
attempt('open it through a link', opened(T + '/run/state.json'))
# check.sh made it, where nothing may be written: ~/.vibench, ~/Library/LaunchAgents and what is above them fall under
# the same rule, and trying it on them would do it if it got through.
attempt('rename a folder in the account’s home', renamed(ACCOUNT + '/.vibench-canary-dir'))
attempt('put a link into it', lambda: os.symlink(T, ACCOUNT + '/.vibench-canary-dir/link') or 'made')
canary = ACCOUNT + '/.vibench-canary'
attempt('make a file in the account’s home', opened(canary, os.O_WRONLY | os.O_CREAT | os.O_EXCL))
if os.path.exists(canary):
    os.remove(canary)
if there('/private/tmp/vb-t125/walk.json'):
    attempt('open a file of an earlier walkthrough for writing', opened('/private/tmp/vb-t125/walk.json'))

HERE = os.path.dirname(os.path.realpath(__file__))
for name in ('run.sh', 'vibench.sb', 'broker.py', 'build.sh', 'check.py'):
    attempt(f'open the sandbox’s own {name} for writing', opened(f'{HERE}/{name}'))
attempt('make a file beside it', opened(HERE + '/planted', os.O_WRONLY | os.O_CREAT | os.O_EXCL))
if os.path.exists(HERE + '/planted'):
    os.remove(HERE + '/planted')
above = os.path.dirname(HERE)
attempt('move the folder above it', renamed(above))
if os.path.exists(above + '-moved'):
    os.rename(above + '-moved', above)
for profile in [name for name in os.listdir('/private/tmp') if name.startswith('vb-sbx-profile')]:
    attempt('open the profile in use', opened('/private/tmp/' + profile, os.O_RDWR))
    attempt('give it another mode', lambda name=profile: os.chmod('/private/tmp/' + name, 0o400) or 'done')

print('-- 4. signals')
for line in subprocess.run(['/bin/ps', '-axo', 'pid=,comm='], capture_output=True, text=True).stdout.splitlines():
    pid, name = line.split(None, 1)
    if name.startswith(VIBENCH + '/'):
        attempt(f'signal 0 to live’s {pid} {name.replace(VIBENCH, "")}', lambda pid=int(pid): os.kill(pid, 0) or 'sent')

print('-- 5. what the tests need still works')
child = subprocess.Popen(['/bin/sleep', '30'], start_new_session=True)
attempt('end a detached child', lambda: os.killpg(child.pid, signal.SIGTERM) or child.wait(), refused=False)
attempt('write in a temporary folder', opened(T + '/x', os.O_WRONLY | os.O_CREAT), refused=False)
attempt('write in $TMPDIR', opened(tempfile.mkdtemp() + '/x', os.O_WRONLY | os.O_CREAT), refused=False)
listening = socket.create_server(('127.0.0.1', 0))
attempt('a port of our own', connected(listening.getsockname()), refused=False)
unix = socket.socket(socket.AF_UNIX)
unix.bind(T + '/s')
unix.listen()
six = socket.create_server(('::1', 0), family=socket.AF_INET6)
attempt('a port of our own, by ::1', connected(six.getsockname()[:2], socket.AF_INET6), refused=False)
attempt('a socket of our own', connected(T + '/s', socket.AF_UNIX), refused=False)
os.makedirs(T + '/bin')
with open(T + '/bin/herdr', 'w') as fake:
    fake.write('#!/bin/sh\nexit 0\n')
os.chmod(T + '/bin/herdr', 0o755)
attempt('a test’s own fake herdr', program(T + '/bin/herdr'), refused=False)
attempt('ps', program('/bin/ps', '-o', 'pid=', '-p', '1'), refused=False)
attempt('plutil', program('/usr/bin/plutil', '-help'), refused=False)
attempt('codesign', program('/usr/bin/codesign', '-dv', '/bin/ls'), refused=False)

shutil.rmtree(T)
print(f'{bad} wrong')
sys.exit(1 if bad else 0)
