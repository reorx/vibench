"""hangup.py <file> <text> <command…>: runs the command on a terminal of its own, and closes that terminal once <file>
contains <text> while the command still runs, as closing the window does. Prints what was on it."""

import os
import pty
import select
import sys
import time

file, text, *command = sys.argv[1:]
pid, terminal = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
shown = b''
until = time.time() + 90
closed = False
while time.time() < until:
    if select.select([terminal], [], [], 0.05)[0]:
        try:
            shown += os.read(terminal, 65536)
        except OSError:
            break
    if os.path.exists(file):
        with open(file) as now:
            if text in now.read():
                os.close(terminal)
                closed = True
                break
print(shown.decode(errors='replace').replace('\r\n', '\n').strip())
print('--- the terminal was closed' if closed else '--- it ended before the terminal was closed')
_, status = os.waitpid(pid, 0)
print(f'the command ended with {os.waitstatus_to_exitcode(status)}')
sys.exit(0 if closed else 1)
