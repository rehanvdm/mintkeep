// dm-verity: the kernel checks each block of a disk image against a hash that MintKeep gives at start.
package main

import (
	"encoding/binary"
	"fmt"
	"os"
	"strings"
	"syscall"
	"unsafe"
)

func dm(nr uintptr, name string, flags uint32, extra []byte) error {
	f, err := os.OpenFile("/dev/mapper/control", os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	b := make([]byte, 312+len(extra))
	le := binary.LittleEndian
	le.PutUint32(b[0:], 4)
	le.PutUint32(b[12:], uint32(len(b)))
	le.PutUint32(b[16:], 312)
	if extra != nil {
		le.PutUint32(b[20:], 1)
	}
	le.PutUint32(b[28:], flags)
	copy(b[48:], name)
	copy(b[312:], extra)
	if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), 0xC138FD00|nr, uintptr(unsafe.Pointer(&b[0]))); e != 0 {
		return e
	}
	return nil
}

// verity makes /dev/dm-<n> from a disk. spec is "<data blocks>:<root hash>:<salt>", and the hash tree follows the data.
func verity(n int, disk, spec string) (string, error) {
	p := strings.Split(spec, ":")
	var blocks uint64
	fmt.Sscan(p[0], &blocks)
	params := fmt.Sprintf("1 %s %s 4096 4096 %d %d sha256 %s %s", disk, disk, blocks, blocks, p[1], p[2])
	t := make([]byte, 40, 40+len(params)+8)
	binary.LittleEndian.PutUint64(t[8:], blocks*8)
	copy(t[24:], "verity")
	t = append(append(t, params...), 0)
	for len(t)%8 != 0 {
		t = append(t, 0)
	}
	name := fmt.Sprintf("v%d", n)
	if err := dm(3, name, 0, nil); err != nil {
		return "", fmt.Errorf("create: %w", err)
	}
	if err := dm(9, name, 1, t); err != nil { // read-only
		return "", fmt.Errorf("table: %w", err)
	}
	if err := dm(6, name, 0, nil); err != nil {
		return "", fmt.Errorf("resume: %w", err)
	}
	return fmt.Sprintf("/dev/dm-%d", n), nil
}
