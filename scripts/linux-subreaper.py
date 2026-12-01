"""Reap orphaned children while a local command runs in a Linux container."""

import ctypes
import os
import signal
import subprocess
import sys


def main(argv):
    if not argv or sys.platform != 'linux':
        sys.exit('Usage on Linux: python3 scripts/linux-subreaper.py COMMAND [ARGS...]')
    # PR_SET_CHILD_SUBREAPER makes orphaned descendants our children so the
    # container's PID 1 does not have to collect them.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0):
        raise OSError(ctypes.get_errno(), 'Could not register child subreaper')

    child = subprocess.Popen(argv, start_new_session=True)

    def forward(signum, _frame):
        try:
            os.kill(child.pid, signum)
        except ProcessLookupError:
            pass

    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, forward)
    while True:
        pid, status = os.waitpid(-1, 0)
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
