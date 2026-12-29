# Runs a command in a real terminal of its own. stdin: {"argv", "env", "steps": [[wait for, send], ...], "rows", "cols"}
# A step sends text, {"signal": n} or {"hangup": true}. stdout: {"output": base64, "code", "restored", "left"}:
# restored = the terminal has the settings it had before, left = the number of steps that were not reached.
import base64, fcntl, json, os, select, signal, struct, sys, termios, time

job = json.load(sys.stdin)


def settings(f):
    # PENDIN is no setting: the kernel sets it on a change to line input and clears it at the next read.
    v = termios.tcgetattr(f)
    v[3] &= ~getattr(termios, "PENDIN", 0x20000000 if sys.platform == "darwin" else 0o40000)
    return v


fd, child_side = os.openpty()
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", job.get("rows", 24), job.get("cols", 80), 0, 0))
report, report_in = os.pipe()
release_out, release = os.pipe()
if os.fork() == 0:
    # The place of the shell: it starts the command, waits for it and compares the settings of the terminal.
    for n in (fd, report, release):
        os.close(n)
    os.setsid()
    fcntl.ioctl(child_side, termios.TIOCSCTTY, 0)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    before = settings(child_side)
    pid = os.fork()
    if pid == 0:
        signal.signal(signal.SIGHUP, signal.SIG_DFL)
        for n in (0, 1, 2):
            os.dup2(child_side, n)
        os.closerange(3, 256)
        os.execvpe(job["argv"][0], job["argv"], job["env"])
    os.write(report_in, b"%d\n" % pid)
    status = os.waitpid(pid, 0)[1]
    try:
        restored = settings(child_side) == before
    except termios.error:
        restored = None
    code = -os.WTERMSIG(status) if os.WIFSIGNALED(status) else os.WEXITSTATUS(status)
    os.write(report_in, json.dumps({"code": code, "restored": restored}).encode() + b"\n")
    os.read(release_out, 1)  # until the output has been read
    os._exit(0)
for n in (child_side, report_in, release_out):
    os.close(n)
report = os.fdopen(report)
pid = int(report.readline())

output = b""
seen = 0
steps = job["steps"]
hung_up = False
result = None
deadline = time.time() + 30
while time.time() < deadline and result is None:
    if select.select([report], [], [], 0)[0]:
        result = json.loads(report.readline())
    while not hung_up and select.select([fd], [], [], 0.02)[0]:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        output += data
    if hung_up:
        time.sleep(0.02)
    if steps and not hung_up and result is None:
        at = output.find(steps[0][0].encode(), seen)
        if at >= 0:
            seen = at + len(steps[0][0].encode())
            act = steps.pop(0)[1]
            if isinstance(act, str):
                os.write(fd, act.encode())
            elif "signal" in act:
                os.kill(pid, act["signal"])
            else:
                os.close(fd)
                hung_up = True
if result is None:
    os.kill(pid, signal.SIGKILL)
    result = {"code": "timeout", "restored": None}
print(json.dumps({**result, "output": base64.b64encode(output).decode(), "left": len(steps)}))
