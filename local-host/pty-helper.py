#!/usr/bin/env python3
# Runs a login shell in a real pseudo-terminal.
# stdin  -> shell input, shell output -> stdout (raw bytes)
# fd 3   <- control lines: {"cols": N, "rows": N}
import fcntl, json, os, pty, select, signal, struct, sys, termios

cols, rows = int(sys.argv[1]) if len(sys.argv) > 1 else 100, int(sys.argv[2]) if len(sys.argv) > 2 else 30
pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.path.expanduser("~"))
    env = dict(os.environ, TERM="xterm-256color", COLORTERM="truecolor")
    shell = env.get("SHELL", "/bin/bash")
    os.execvpe(shell, [shell, "-l"], env)

def resize(c, r):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    try:
        os.kill(pid, signal.SIGWINCH)
    except ProcessLookupError:
        pass

resize(cols, rows)
ctl_buf = b""
inputs = [0, fd, 3]
while True:
    try:
        ready, _, _ = select.select(inputs, [], [])
    except InterruptedError:
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            inputs.remove(0)
        else:
            os.write(fd, data)
    if 3 in ready:
        data = os.read(3, 4096)
        if not data:
            inputs.remove(3)
        else:
            ctl_buf += data
            while b"\n" in ctl_buf:
                line, ctl_buf = ctl_buf.split(b"\n", 1)
                try:
                    msg = json.loads(line)
                    resize(max(10, min(500, int(msg["cols"]))), max(5, min(200, int(msg["rows"]))))
                except Exception:
                    pass
try:
    os.kill(pid, signal.SIGHUP)
except ProcessLookupError:
    pass
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else 0)
