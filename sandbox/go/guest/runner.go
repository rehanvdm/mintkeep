// One runner per command, PID 1 of its own process, mount and network spaces. It prepares the view and starts the CLI.
package main

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/creack/pty"

	"mintkeep/sandbox/frame"
)

type run struct {
	RunReq
	c       *frame.Conn
	mu      sync.Mutex
	streams map[uint32]*stream
	execs   map[uint32]func(frame.Msg)
	ids     uint32
	names   *names
	stdio   [3]*os.File // the CLI's own stdin, stdout and stderr
	ptmx    *os.File
	base    map[string]string
	busy    sync.Mutex // held while terminal output is on its way
}

func (R *run) newID() uint32 { R.mu.Lock(); defer R.mu.Unlock(); R.ids += 2; return R.ids - 1 }

func (R *run) mounts() {
	must("private", syscall.Mount("", "/", "", syscall.MS_REC|syscall.MS_PRIVATE, ""))
	// The CLI's own home folder, at the same path as the caller's home folder.
	must("home", mount("/homes/"+R.Name, R.Home, "", syscall.MS_BIND, ""))
	for _, b := range R.Binds {
		src := "/mnt/mac" + strings.TrimPrefix(b, R.Share)
		if i, err := os.Stat(src); err == nil && !i.IsDir() {
			os.MkdirAll(filepath.Dir(b), 0o755)
			if f, err := os.OpenFile(b, os.O_CREATE, 0o644); err == nil {
				f.Close()
			}
			must("bind", syscall.Mount(src, b, "", syscall.MS_BIND, ""))
			continue
		}
		must("bind", mount(src, b, "", syscall.MS_BIND, ""))
		// New parent folders inside the home folder belong to the CLI's user.
		for d := filepath.Dir(b); strings.HasPrefix(d, R.Home+"/"); d = filepath.Dir(d) {
			os.Chown(d, int(R.Uid), int(R.Uid))
		}
	}
	must("hide", mount("none", "/homes", "tmpfs", 0, "mode=700"))
	must("hide", mount("none", "/mnt", "tmpfs", 0, "mode=700"))
	must("tmp", mount("tmp", "/tmp", "tmpfs", 0, "mode=1777"))
	must("run", mount("run", "/run", "tmpfs", 0, "mode=755"))
	must("dev", mount("dev", "/dev", "tmpfs", 0, "mode=755"))
	for n, mn := range map[string][2]uint32{"null": {1, 3}, "zero": {1, 5}, "full": {1, 7}, "random": {1, 8}, "urandom": {1, 9}, "tty": {5, 0}} {
		syscall.Mknod("/dev/"+n, syscall.S_IFCHR|0o666, int(mn[0]<<8|mn[1]))
		os.Chmod("/dev/"+n, 0o666)
	}
	os.Symlink("/proc/self/fd", "/dev/fd")
	for i, n := range []string{"stdin", "stdout", "stderr"} {
		os.Symlink("/proc/self/fd/"+string(rune('0'+i)), "/dev/"+n)
	}
	must("pts", mount("devpts", "/dev/pts", "devpts", 0, "newinstance,ptmxmode=0666,mode=620"))
	os.Symlink("pts/ptmx", "/dev/ptmx")
	must("shm", mount("shm", "/dev/shm", "tmpfs", 0, "mode=1777"))
	must("proc", mount("proc", "/proc", "proc", syscall.MS_NOSUID|syscall.MS_NODEV, "hidepid=2"))
	if R.Strict { // only the CLI itself runs here, every other program starts on the Mac
		for _, d := range []string{"/usr/bin", "/usr/sbin", "/usr/local/bin"} {
			must("stubs", mount("/stubs/"+R.StubID, d, "", syscall.MS_BIND, ""))
		}
	}
}

func runner() {
	R := &run{c: frame.New(os.NewFile(3, "mk")), streams: map[uint32]*stream{}, execs: map[uint32]func(frame.Msg){}, ids: 2, base: map[string]string{},
		names: &names{ip: map[string]netip.Addr{}, name: map[netip.Addr]string{}}}
	syscall.CloseOnExec(3)
	m, err := R.c.Read()
	must("request", err)
	json.Unmarshal(m.P, &R.RunReq)
	R.mounts()
	os.MkdirAll(R.Cwd, 0o755) // a folder that MintKeep does not share is empty here
	must("net", setupNet())
	for name, data := range R.Files {
		writeOwned(filepath.Join(R.Home, name), []byte(data), 0o600, R.Uid)
		os.Chown(filepath.Dir(filepath.Join(R.Home, name)), int(R.Uid), int(R.Uid))
	}
	go R.names.dns()
	go R.forward()
	go R.execServer()

	cmd := &exec.Cmd{Path: R.Bin, Args: append([]string{R.Name}, R.Args...), Dir: R.Cwd}
	R.Env["HOME"], R.Env["TMPDIR"], R.Env["USER"], R.Env["LOGNAME"] = R.Home, "/tmp", "user", "user"
	R.Env["PATH"] = filepath.Dir(R.Bin) + ":/usr/bin:/usr/sbin:/stubs/" + R.StubID
	for k, v := range R.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
		R.base[k] = v
	}
	attr := &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: R.Uid, Gid: R.Uid}}
	cmd.SysProcAttr = attr
	outWin, errc := frame.NewWindow(), make(chan struct{}, 3)
	pump := func(t byte, r *os.File) {
		b := make([]byte, 64*1024)
		for {
			n, err := r.Read(b)
			if n > 0 {
				R.busy.Lock()
				ok := outWin.Take(n) && R.c.Send(t, 0, 0, b[:n]) == nil
				R.busy.Unlock()
				if !ok {
					break
				}
			}
			if err != nil {
				break
			}
		}
		errc <- struct{}{}
	}
	var stdin *os.File
	var tty *os.File
	pumps := 0
	if R.Tty[0] || R.Tty[1] || R.Tty[2] {
		R.ptmx, tty, err = pty.Open()
		must("pty", err)
		os.Chown(tty.Name(), int(R.Uid), int(R.Uid))
		pty.Setsize(R.ptmx, &pty.Winsize{Rows: R.Rows, Cols: R.Cols})
		// This process is the session leader, like a shell, so that Ctrl-Z can stop the CLI.
		signal.Notify(make(chan os.Signal, 1), syscall.SIGHUP, syscall.SIGTTOU, syscall.SIGTTIN, syscall.SIGTSTP) // not Ignore: the CLI would inherit that
		syscall.Setsid()
		syscall.Syscall(syscall.SYS_IOCTL, tty.Fd(), syscall.TIOCSCTTY, 0)
		attr.Foreground, attr.Ctty = true, int(tty.Fd())
		pumps++
	} else {
		attr.Setpgid = true
	}
	var closeAfter []*os.File
	for i := range 3 {
		if R.Tty[i] {
			R.stdio[i] = tty
			continue
		}
		pr, pw, _ := os.Pipe()
		if i == 0 {
			R.stdio[0], stdin = pr, pw
			closeAfter = append(closeAfter, pr)
		} else {
			R.stdio[i] = pw
			closeAfter = append(closeAfter, pw)
			pumps++
			go pump([]byte{0, frame.Out, frame.Err}[i], pr)
		}
	}
	if R.ptmx != nil {
		go pump(map[bool]byte{true: frame.Out, false: frame.Err}[R.Tty[1]], R.ptmx)
		if R.Tty[0] {
			stdin = R.ptmx
		}
		closeAfter = append(closeAfter, tty)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = R.stdio[0], R.stdio[1], R.stdio[2]
	R.identify()
	stdinIno := inode(R.stdio[0])
	// The kernel rule for the CLI and all that it starts: no machine code from shared folders. See tool.aa.
	runtime.LockOSThread()
	os.WriteFile("/proc/thread-self/attr/apparmor/exec", []byte("exec mk-tool"), 0)
	if err := cmd.Start(); err != nil {
		R.c.Send(frame.Err, 0, 0, []byte("mintkeep: "+err.Error()+"\n"))
		R.c.JSON(frame.Exit, 0, 0, map[string]int{"code": 126})
		time.Sleep(time.Second)
		return
	}
	for _, f := range closeAfter {
		if f != tty {
			f.Close()
		}
	}
	if !R.Tty[0] {
		go func() { waitReader(stdinIno); R.c.Send(frame.Want, 0, 0, nil) }()
	}
	inq := make(chan []byte, 65536)
	go func() {
		for p := range inq {
			if len(p) == 0 {
				if !R.Tty[0] {
					stdin.Close()
				}
				continue
			}
			stdin.Write(p)
			R.c.U32(frame.Ack, 0, 0, uint32(len(p)))
		}
	}()
	pid := cmd.Process.Pid
	go func() {
		for {
			m, err := R.c.Read()
			if err != nil {
				syscall.Kill(-1, syscall.SIGKILL)
				os.Exit(0)
			}
			switch m.Type {
			case frame.In:
				inq <- m.P
			case frame.InEOF:
				inq <- nil
			case frame.Winch:
				var w pty.Winsize
				var s struct{ Rows, Cols uint16 }
				json.Unmarshal(m.P, &s)
				w.Rows, w.Cols = s.Rows, s.Cols
				if R.ptmx != nil {
					pty.Setsize(R.ptmx, &w)
				}
			case frame.Sig:
				if s := syscall.Signal(m.P[0]); s == syscall.SIGKILL {
					syscall.Kill(-1, s)
				} else {
					syscall.Kill(-pid, s)
				}
			case frame.Ack:
				if m.Stream == 0 {
					outWin.Give(int(frame.U32(m.P)))
				} else if s := R.get(m.Stream); s != nil {
					s.win.Give(int(frame.U32(m.P)))
				} else if e := R.exec(m.Stream); e != nil {
					e(m)
				}
			case frame.Data, frame.EOF, frame.Closed:
				if e := R.exec(m.Stream); e != nil {
					e(m)
				} else if s := R.get(m.Stream); s != nil {
					if m.Type == frame.Data {
						s.in <- m.P
					} else {
						s.end()
					}
				}
			}
		}
	}()
	var ws syscall.WaitStatus
	for { // also collects orphans, because this process is PID 1 here
		w, err := syscall.Wait4(-1, &ws, syscall.WUNTRACED, nil)
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			break
		}
		if w == pid && ws.Stopped() {
			R.c.Send(frame.Stopped, 0, 0, nil)
			continue
		}
		if w == pid {
			break
		}
	}
	code := ws.ExitStatus()
	if ws.Signaled() {
		code = 128 + int(ws.Signal())
	}
	syscall.Kill(-1, syscall.SIGKILL) // nothing outlives its run
	if tty != nil {
		tty.Close()
	}
	for i := 0; i < pumps; i++ {
		select {
		case <-errc:
		case <-time.After(2 * time.Second):
		}
	}
	R.c.JSON(frame.Exit, 0, 0, map[string]int{"code": code})
	select {} // init ends this process
}

func (R *run) get(id uint32) *stream          { R.mu.Lock(); defer R.mu.Unlock(); return R.streams[id] }
func (R *run) exec(id uint32) func(frame.Msg) { R.mu.Lock(); defer R.mu.Unlock(); return R.execs[id] }

type fdID struct{ dev, ino, rdev uint64 }

func idOf(f *os.File) (k fdID) {
	var s syscall.Stat_t
	syscall.Fstat(int(f.Fd()), &s)
	return fdID{uint64(s.Dev), s.Ino, uint64(s.Rdev)}
}

var stdioIDs [3]fdID

func (R *run) identify() {
	for i, f := range R.stdio {
		stdioIDs[i] = idOf(f)
	}
}

var tmpPath = regexp.MustCompile(`/tmp/[^\s'"=:]+`)

// execServer: a stub in the VM asks to start a program on the Mac. The stub passes its own stdin, stdout and stderr.
func (R *run) execServer() {
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: "/run/exec.sock", Net: "unix"})
	must("exec socket", err)
	os.Chmod("/run/exec.sock", 0o666)
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			return
		}
		go R.hostExec(c)
	}
}

func (R *run) hostExec(c *net.UnixConn) {
	defer c.Close()
	var hdr [4]byte
	oob := make([]byte, 256)
	n, on, _, _, err := c.ReadMsgUnix(hdr[:], oob)
	if err != nil || n != 4 {
		return
	}
	msgs, _ := syscall.ParseSocketControlMessage(oob[:on])
	if len(msgs) == 0 {
		return
	}
	fds, _ := syscall.ParseUnixRights(&msgs[0])
	p := make([]byte, binary.BigEndian.Uint32(hdr[:]))
	if _, err := io.ReadFull(c, p); err != nil || len(fds) != 3 {
		return
	}
	var q struct {
		Argv []string
		Cwd  string
		Env  []string
	}
	json.Unmarshal(p, &q)
	files := [3]*os.File{}
	kinds := [3]string{}
	for i, fd := range fds {
		files[i] = os.NewFile(uintptr(fd), "fd")
		defer files[i].Close()
		id := idOf(files[i])
		kinds[i] = "stream"
		if id.rdev == 1<<8|3 {
			kinds[i] = "null"
		}
		for _, j := range []int{i, 0, 1, 2} {
			if id == stdioIDs[j] {
				kinds[i] = "run" + string(rune('0'+j))
				break
			}
		}
	}
	set, unset := map[string]string{}, []string{}
	seen := map[string]bool{}
	for _, kv := range q.Env {
		k, v, _ := strings.Cut(kv, "=")
		seen[k] = true
		if b, ok := R.base[k]; (!ok || b != v) && k != "PWD" && k != "OLDPWD" && k != "SHLVL" && k != "_" {
			set[k] = v
		}
	}
	for k := range R.base {
		if !seen[k] {
			unset = append(unset, k)
		}
	}
	// Temporary files that the CLI passes by name, for example a message to edit. Login files are never passed.
	att := map[string]string{}
	for _, a := range q.Argv {
		for _, f := range tmpPath.FindAllString(a, -1) {
			if i, err := os.Lstat(f); err == nil && i.Mode().IsRegular() && i.Size() < 10<<20 {
				b, _ := os.ReadFile(f)
				att[f] = base64.StdEncoding.EncodeToString(b)
			}
		}
	}
	if R.ptmx != nil { // let the terminal output that came first go first
		for range 100 {
			var k int32
			syscall.Syscall(syscall.SYS_IOCTL, R.ptmx.Fd(), 0x541B, uintptr(unsafe.Pointer(&k)))
			if k == 0 {
				break
			}
			time.Sleep(time.Millisecond)
		}
	}
	R.busy.Lock()
	R.busy.Unlock()
	id := R.newID()
	win := frame.NewWindow()
	// Not written in the reader's loop: a program that reads slowly must not hold up the rest of this run. The window keeps it at 1 MB.
	output := make(chan []byte, 65536)
	closed, result := false, []byte(nil) // only the reader's loop writes these, before it closes the channel
	R.mu.Lock()
	R.execs[id] = func(m frame.Msg) {
		switch m.Type {
		case frame.Ack:
			win.Give(int(frame.U32(m.P)))
		case frame.Data:
			output <- m.P
		case frame.Closed:
			if !closed {
				closed = true
				result = m.P
				close(output)
			}
		}
	}
	R.mu.Unlock()
	R.c.JSON(frame.Open, 0, id, map[string]any{"kind": "exec", "argv": q.Argv, "cwd": q.Cwd, "set": set, "unset": unset, "fds": kinds, "files": att})
	if kinds[0] == "stream" {
		go func() {
			b := make([]byte, 32*1024)
			for {
				n, err := files[0].Read(b[1:])
				if n > 0 && win.Take(n) {
					R.c.Send(frame.Data, 0, id, b[:n+1])
				}
				if err != nil {
					R.c.Send(frame.EOF, 0, id, nil)
					return
				}
			}
		}()
	}
	go func() { // signals for the stub go to the host program
		b := make([]byte, 1)
		for {
			if _, err := c.Read(b); err != nil {
				R.c.Send(frame.ExecSig, 0, id, []byte{1})
				return
			}
			R.c.Send(frame.ExecSig, 0, id, b)
		}
	}()
	var res struct {
		Code  int
		Files map[string]string
	}
	res.Code = 127
	for p := range output {
		files[p[0]].Write(p[1:])
		R.c.U32(frame.Ack, 0, id, uint32(len(p)-1))
	}
	json.Unmarshal(result, &res)
	for f, d := range res.Files {
		if _, ok := att[f]; ok {
			b, _ := base64.StdEncoding.DecodeString(d)
			os.WriteFile(f, b, 0o600)
		}
	}
	R.mu.Lock()
	delete(R.execs, id)
	R.mu.Unlock()
	c.Write([]byte{byte(res.Code)})
}
