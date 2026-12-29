// waitReader finds the moment when the CLI really reads its input. Only then does the shim read the caller's input,
// so `while read x; do gh ...; done` keeps its lines, and a program on the Mac gets the input untouched.
package main

import (
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func waitReader(ino uint64) {
	want := fmt.Sprintf("pipe:[%d]", ino)
	is := func(p string, fd uint64) bool {
		l, _ := os.Readlink(fmt.Sprintf("%s/fd/%d", p, uint32(fd)))
		return l == want
	}
	for wait := time.Millisecond; ; time.Sleep(wait) {
		if wait < 16*time.Millisecond {
			wait += wait / 4
		}
		tasks, _ := filepath.Glob("/proc/[0-9]*/task/*/syscall")
		for _, t := range tasks {
			p := strings.Join(strings.Split(t, "/")[:3], "/")
			if p == "/proc/1" {
				continue
			}
			b, _ := os.ReadFile(t)
			var nr int
			var a [3]uint64
			if n, _ := fmt.Sscanf(string(b), "%d 0x%x 0x%x 0x%x", &nr, &a[0], &a[1], &a[2]); n < 4 {
				continue
			}
			switch nr {
			case 63, 65, 76: // read, readv, splice
				if is(p, a[0]) {
					return
				}
			case 73: // ppoll
				if f, err := os.Open(p + "/mem"); err == nil && a[1] < 1024 {
					m := make([]byte, 8*a[1])
					f.ReadAt(m, int64(a[0]))
					f.Close()
					for i := 0; i+8 <= len(m); i += 8 {
						if binary.LittleEndian.Uint16(m[i+4:])&1 != 0 && is(p, uint64(binary.LittleEndian.Uint32(m[i:]))) {
							return
						}
					}
				}
			case 72: // pselect6
				if is(p, 0) {
					return
				}
			case 22, 441: // epoll
				i, _ := os.ReadFile(fmt.Sprintf("%s/fdinfo/%d", p, uint32(a[0])))
				for _, l := range strings.Split(string(i), "\n") {
					var fd uint64
					if n, _ := fmt.Sscanf(l, "tfd: %d", &fd); n == 1 && is(p, fd) {
						return
					}
				}
			case 426: // io_uring
				if is(p, 0) {
					return
				}
			}
		}
	}
}

func inode(f *os.File) uint64 { var s syscall.Stat_t; syscall.Fstat(int(f.Fd()), &s); return s.Ino }
