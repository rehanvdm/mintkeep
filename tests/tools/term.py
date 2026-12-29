# Runs a command in a real terminal: python3 term.py '[["expect","re"],["send","text"],["resize",rows,cols],["sleep",s]]' cmd args...
import sys, os, pty, json, re, select, time, fcntl, termios, struct, signal
steps = json.loads(sys.argv[1]); out = b""
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
size = lambda r, c: fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
size(24, 80); before = termios.tcgetattr(fd); pos = 0
def pump(t):
    global out
    r, _, _ = select.select([fd], [], [], t)
    if not r: return True
    try: d = os.read(fd, 65536)
    except OSError: return False
    out += d
    for _ in range(d.count(b"\x1b[6n")): os.write(fd, b"\x1b[24;80R") # "where is the cursor?", which every terminal answers
    return bool(d)
fail = None
for s in steps:
    if s[0] == "expect":
        end = time.time() + 8
        while True:
            m = re.search(s[1].encode(), out[pos:])
            if m: pos += m.end(); break
            if time.time() > end or not pump(0.2) and not re.search(s[1].encode(), out[pos:]): fail = s[1]; break
        if fail: break
    elif s[0] == "send": os.write(fd, s[1].encode())
    elif s[0] == "resize": size(s[1], s[2])
    elif s[0] == "sleep":
        e = time.time() + s[1]
        while time.time() < e: pump(0.05)
end = time.time() + 8; st = None
while time.time() < end:
    pump(0.05); p, w = os.waitpid(pid, os.WNOHANG)
    if p: st = os.waitstatus_to_exitcode(w) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(w) if os.WIFEXITED(w) else -os.WTERMSIG(w)); break
if st is None: os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
while select.select([fd], [], [], 0.05)[0]:
    if not pump(0): break
try: same = termios.tcgetattr(fd) == before
except Exception: same = None
print(json.dumps({"code": st, "fail": fail, "sameTerminal": same, "out": out.decode(errors="replace")}))
