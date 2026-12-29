package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"mintkeep/sandbox/frame"
)

// The Linux names of programs that have another name on a Mac.
var alias = map[string]string{"xdg-open": "open", "x-www-browser": "open", "www-browser": "open", "sensible-browser": "open", "wslview": "open", "xclip": "pbcopy", "xsel": "pbcopy", "wl-copy": "pbcopy"}

// host starts a program that the CLI asked for. It gets the caller's own environment plus what the CLI changed.
func (s *shim) host(id uint32, p []byte) {
	var q struct {
		Argv  []string
		Cwd   string
		Set   map[string]string
		Unset []string
		Fds   [3]string
		Files map[string]string
	}
	json.Unmarshal(p, &q)
	name := q.Argv[0]
	if a, ok := alias[name]; ok {
		name = a
	}
	if mk, ok := s.commands[name]; ok { // `gh repo clone` starts git: it must have MintKeep's login too
		name = mk
	}
	files := map[string]string{} // path in the VM -> path here
	var dir string
	for f, d := range q.Files {
		if dir == "" {
			dir, _ = os.MkdirTemp("", "mk-")
			defer os.RemoveAll(dir)
		}
		here := filepath.Join(dir, filepath.Base(f))
		b, _ := base64.StdEncoding.DecodeString(d)
		os.WriteFile(here, b, 0o600)
		files[f] = here
	}
	args := append([]string{}, q.Argv[1:]...)
	for i := range args {
		for f, h := range files {
			args[i] = strings.ReplaceAll(args[i], f, h)
		}
	}
	c := exec.Command(name, args...)
	c.Dir = q.Cwd
	if _, err := os.Stat(q.Cwd); err != nil {
		c.Dir, _ = os.Getwd()
	}
	unset := map[string]bool{}
	for _, k := range q.Unset {
		unset[k] = true
	}
	for _, kv := range os.Environ() {
		if k, _, _ := strings.Cut(kv, "="); !unset[k] {
			c.Env = append(c.Env, kv)
		}
	}
	for k, v := range q.Set {
		c.Env = append(c.Env, k+"="+v)
	}
	win := frame.NewWindow()
	in := make(chan []byte, 65536)
	s.mu.Lock()
	s.wins[id], s.outs[id], s.stdin[id] = win, c, in
	s.mu.Unlock()
	std := map[string]*os.File{"run0": os.Stdin, "run1": os.Stdout, "run2": os.Stderr}
	if q.Fds[0] == "stream" {
		w, _ := c.StdinPipe()
		go func() {
			for p := range in {
				if p == nil {
					w.Close()
					return
				}
				w.Write(p)
				s.c.U32(frame.Ack, 0, id, uint32(len(p)))
			}
		}()
	} else if f := std[q.Fds[0]]; f != nil {
		c.Stdin = f
	}
	var wg sync.WaitGroup
	var pipes []*os.File
	for i := 1; i < 3; i++ {
		var out *os.File
		if f := std[q.Fds[i]]; f != nil {
			out = f
		} else if q.Fds[i] == "stream" {
			r, w, _ := os.Pipe()
			out = w
			pipes = append(pipes, w)
			wg.Add(1)
			go func() {
				defer wg.Done()
				b := make([]byte, 32*1024)
				b[0] = byte(i)
				for {
					n, err := r.Read(b[1:])
					if n > 0 && win.Take(n) {
						s.c.Send(frame.Data, 0, id, b[:n+1])
					}
					if err != nil {
						return
					}
				}
			}()
		}
		if out != nil && i == 1 {
			c.Stdout = out
		} else if out != nil {
			c.Stderr = out
		}
	}
	keys := c.Stdin == os.Stdin
	screen := keys || c.Stdout == os.Stdout && s.raw != nil
	if screen {
		s.mu.Lock()
		s.children++
		s.mu.Unlock()
		syscall.Write(s.wake[1], []byte{1})
		if keys {
			s.gate.Lock()
			s.gate.Unlock()
		}
		s.rawOff()
	}
	err := c.Start()
	code := 127
	for _, w := range pipes {
		w.Close()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "mintkeep:", err)
	} else {
		c.Wait()
		wg.Wait()
		code = exitCode(c.ProcessState)
	}
	if screen {
		s.rawOn()
		s.mu.Lock()
		s.children--
		s.mu.Unlock()
		syscall.Write(s.wake[1], []byte{1})
	}
	back := map[string]string{}
	for f, h := range files {
		if b, err := os.ReadFile(h); err == nil {
			back[f] = base64.StdEncoding.EncodeToString(b)
		}
	}
	s.mu.Lock()
	delete(s.wins, id)
	delete(s.outs, id)
	delete(s.stdin, id)
	s.mu.Unlock()
	s.c.JSON(frame.Closed, 0, id, map[string]any{"code": code, "files": back})
}

func exitCode(p *os.ProcessState) int {
	if ws, ok := p.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal())
	}
	return p.ExitCode()
}
