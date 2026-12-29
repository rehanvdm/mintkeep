// The stub stands for a program that is not in the VM. It asks MintKeep to start the real one on the Mac.
package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
)

func stub() {
	argv := os.Args
	if filepath.Base(argv[0]) == "binfmt" { // the kernel gave us a script or a Mac program
		argv = argv[1:]
		var sf syscall.Statfs_t
		if e := syscall.Statfs(argv[0], &sf); e == nil && int64(sf.Type) != 0x65735546 { // not in a folder shared from the Mac, so the CLI's own script
			f, _ := os.Open(argv[0])
			l, _ := bufio.NewReader(f).ReadString('\n')
			f.Close()
			i, a, _ := strings.Cut(strings.TrimSpace(strings.TrimPrefix(l, "#!")), " ")
			v := []string{i}
			if a = strings.TrimSpace(a); a != "" {
				v = append(v, a)
			}
			fmt.Fprintln(os.Stderr, i+":", syscall.Exec(i, append(v, argv...), os.Environ()))
			os.Exit(126)
		}
		if p, err := filepath.Abs(argv[0]); err == nil {
			argv[0] = p
		}
	} else {
		argv[0] = filepath.Base(argv[0])
	}
	s, err := net.Dial("unix", "/run/exec.sock")
	if err != nil {
		fmt.Fprintln(os.Stderr, argv[0]+": not found")
		os.Exit(127)
	}
	c := s.(*net.UnixConn)
	cwd, _ := os.Getwd()
	p, _ := json.Marshal(map[string]any{"Argv": argv, "Cwd": cwd, "Env": os.Environ()})
	c.WriteMsgUnix(binary.BigEndian.AppendUint32(nil, uint32(len(p))), syscall.UnixRights(0, 1, 2), nil)
	c.Write(p)
	sig := make(chan os.Signal, 8)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT)
	go func() {
		for s := range sig {
			c.Write([]byte{byte(s.(syscall.Signal))})
		}
	}()
	b := []byte{127}
	c.Read(b)
	os.Exit(int(b[0]))
}
