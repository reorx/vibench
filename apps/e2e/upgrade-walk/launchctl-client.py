#!/usr/bin/python3
"""VIBENCH_LAUNCHCTL of the walkthrough's host while the real launchd runs its jobs: asks broker.py, says what it said."""

import json
import socket
import sys

server = socket.socket(socket.AF_UNIX)
server.connect('/private/tmp/vb-w3/launchd.sock')
with server, server.makefile('rw') as stream:
    stream.write(json.dumps(sys.argv[1:]) + '\n')
    stream.flush()
    code, out, err = json.loads(stream.readline())
sys.stdout.write(out)
sys.stderr.write(err)
sys.exit(code)
