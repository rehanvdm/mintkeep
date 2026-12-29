// The command behind gh-mk, git-mk and the others: one program, linked once per name. It holds no login. It shows the
// CLI's terminal, and starts the programs that the CLI asks for, as the caller, on the caller's machine.
package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
	"golang.org/x/term"

	"mintkeep/sandbox/frame"
)

// config is written by the app, next to the folder of this program.
type config struct {
	Socket string
	// Launch starts the app. Absent in a build that is not installed.
	Launch []string
	// Commands: a CLI's own name -> its MintKeep command, for the ones that a CLI starts itself.
	Commands map[string]string
}

const launchWait = 30 * time.Second

func fail(code int, a ...any) {
	fmt.Fprintln(os.Stderr, append([]any{"mintkeep:"}, a...)...)
	os.Exit(code)
}

func readConfig() (c config, dir string) {
	exe, _ := os.Executable()
	exe, _ = filepath.EvalSymlinks(exe)
	dir = filepath.Dir(filepath.Dir(exe))
	b, err := os.ReadFile(filepath.Join(dir, "client.json"))
	if err != nil || json.Unmarshal(b, &c) != nil {
		fail(127, "this command is not set up. Open MintKeep, then CLI tools.")
	}
	return c, dir
}

// dial starts the app when it does not run.
func dial(c config) net.Conn {
	conn, err := net.Dial("unix", c.Socket)
	if err == nil {
		return conn
	}
	if len(c.Launch) > 0 && exec.Command(c.Launch[0], c.Launch[1:]...).Start() == nil {
		for end := time.Now().Add(launchWait); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
			if conn, err = net.Dial("unix", c.Socket); err == nil {
				return conn
			}
		}
	}
	fail(127, "the MintKeep app is not running. Open it and try again.")
	return nil
}

func main() {
	name := strings.TrimSuffix(filepath.Base(os.Args[0]), "-mk")
	c, dir := readConfig()
	switch name {
	case "git":
		runGit(dir)
	case "git-remote-https", "git-remote-http":
		remoteHTTPS()
		name = "git"
	}
	os.Exit(run(name, c))
}

type shim struct {
	c        *frame.Conn
	commands map[string]string
	raw      *term.State
	mu       sync.Mutex
	gate     sync.Mutex // held while a program on this machine owns the keyboard
	wake     [2]int
	wins     map[uint32]*frame.Window
	outs     map[uint32]*exec.Cmd
	stdin    map[uint32]chan []byte
	inWin    *frame.Window
	children int
}

func (s *shim) rawOn() {
	if term.IsTerminal(0) {
		if st, err := term.MakeRaw(0); err == nil {
			s.raw = st
		}
	}
}

func (s *shim) rawOff() {
	if s.raw != nil {
		term.Restore(0, s.raw)
	}
}

func size() (rows, cols int) {
	for _, f := range []int{1, 2, 0} {
		if w, h, err := term.GetSize(f); err == nil {
			return h, w
		}
	}
	return 24, 80
}

// namedPaths finds the arguments that are files, so that MintKeep can share exactly those.
func namedPaths(args []string) (paths []string) {
	for _, a := range args {
		for _, p := range []string{a, a[strings.IndexByte(a, '=')+1:]} {
			p = strings.TrimPrefix(strings.TrimPrefix(p, "@"), "file://")
			if p == "" {
				continue
			}
			if p, err := filepath.Abs(p); err == nil {
				if _, err := os.Stat(p); err == nil {
					paths = append(paths, p)
					break
				}
			}
		}
	}
	return paths
}

func run(name string, c config) int {
	cwd, _ := os.Getwd()
	// The path without links, because the VM has none of the Mac's (/tmp is one).
	if p, err := filepath.EvalSymlinks(cwd); err == nil {
		cwd = p
	}
	s := &shim{c: frame.New(dial(c)), commands: c.Commands, wins: map[uint32]*frame.Window{}, outs: map[uint32]*exec.Cmd{}, stdin: map[uint32]chan []byte{}, inWin: frame.NewWindow()}
	tty := [3]bool{term.IsTerminal(0), term.IsTerminal(1), term.IsTerminal(2)}
	rows, cols := size()
	env := map[string]string{}
	for _, kv := range os.Environ() {
		k, v, _ := strings.Cut(kv, "=")
		env[k] = v
	}
	paths := namedPaths(os.Args[1:])
	var shown []string
	if name == "git" {
		paths = gitPaths(env)
		json.Unmarshal([]byte(env[shownArgs]), &shown)
	}
	for i, p := range paths {
		if r, err := filepath.EvalSymlinks(p); err == nil {
			paths[i] = r
		}
	}
	s.c.JSON(frame.Run, 0, 0, map[string]any{"name": name, "args": os.Args[1:], "shown": shown, "cwd": cwd, "env": env, "tty": tty, "rows": rows, "cols": cols, "paths": paths})

	sig := make(chan os.Signal, 16)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT, syscall.SIGWINCH)
	go func() {
		for g := range sig {
			if g == syscall.SIGWINCH {
				r, c := size()
				s.c.JSON(frame.Winch, 0, 0, map[string]int{"rows": r, "cols": c})
			} else {
				s.c.Send(frame.Sig, 0, 0, []byte{byte(g.(syscall.Signal))})
			}
		}
	}()
	syscall.Pipe(s.wake[:])
	started := false
	for {
		m, err := s.c.Read()
		if err != nil {
			s.rawOff()
			fail(127, "the app closed the connection")
		}
		if !started && m.Type == frame.Ready { // MintKeep allowed it
			started = true
			s.rawOn()
			if tty[0] {
				go s.keyboard()
			}
			continue
		}
		switch m.Type {
		case frame.Out, frame.Err:
			f := os.Stdout
			if m.Type == frame.Err {
				f = os.Stderr
			}
			if _, err := f.Write(m.P); err != nil { // the reader is gone, for example `| head`
				s.c.Send(frame.Sig, 0, 0, []byte{byte(syscall.SIGPIPE)})
			}
			s.c.U32(frame.Ack, 0, 0, uint32(len(m.P)))
		case frame.Ack:
			if m.Stream == 0 {
				s.inWin.Give(int(frame.U32(m.P)))
			} else if w := s.win(m.Stream); w != nil {
				w.Give(int(frame.U32(m.P)))
			}
		case frame.Want:
			go s.keyboard()
		case frame.Stopped:
			s.rawOff()
			syscall.Kill(0, syscall.SIGSTOP)
			s.rawOn()
			s.c.Send(frame.Sig, 0, 0, []byte{byte(18)}) // Linux SIGCONT
		case frame.Open:
			go s.host(m.Stream, m.P)
		case frame.Data, frame.EOF:
			s.mu.Lock()
			ch := s.stdin[m.Stream]
			s.mu.Unlock()
			if ch != nil {
				if m.Type == frame.EOF {
					ch <- nil
				} else {
					ch <- m.P[1:]
				}
			}
		case frame.ExecSig:
			s.mu.Lock()
			c := s.outs[m.Stream]
			s.mu.Unlock()
			if c != nil && c.Process != nil {
				c.Process.Signal(syscall.Signal(m.P[0]))
			}
		case frame.Exit:
			var e struct{ Code int }
			json.Unmarshal(m.P, &e)
			s.rawOff()
			return e.Code
		}
	}
}

func (s *shim) win(id uint32) *frame.Window { s.mu.Lock(); defer s.mu.Unlock(); return s.wins[id] }

func (s *shim) keyboard() {
	b := make([]byte, 32*1024)
	for {
		s.gate.Lock()
		fds := []unix.PollFd{{Fd: 0, Events: unix.POLLIN}, {Fd: int32(s.wake[0]), Events: unix.POLLIN}}
		_, err := unix.Poll(fds, -1)
		if fds[1].Revents != 0 { // a local program takes the keyboard
			var x [1]byte
			syscall.Read(s.wake[0], x[:])
			s.gate.Unlock()
			for {
				s.mu.Lock()
				n := s.children
				s.mu.Unlock()
				if n == 0 {
					break
				}
				var y [1]byte
				syscall.Read(s.wake[0], y[:]) // wakes when it is done
			}
			continue
		}
		if err == unix.EINTR || fds[0].Revents == 0 {
			s.gate.Unlock()
			continue
		}
		n, err := syscall.Read(0, b)
		s.gate.Unlock()
		if n > 0 {
			s.inWin.Take(n)
			s.c.Send(frame.In, 0, 0, b[:n])
		}
		if n <= 0 && err != syscall.EINTR {
			s.c.Send(frame.InEOF, 0, 0, nil)
			return
		}
	}
}
