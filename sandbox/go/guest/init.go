// PID 1 in the VM. It has no network card: the only way out is one vsock link to MintKeep.
package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"mintkeep/sandbox/frame"
)

type RunReq struct {
	Name, Bin, Cwd, Home, Share, StubID string
	Args                                []string
	Env, Files                          map[string]string
	Uid                                 uint32
	Tty                                 [3]bool
	Rows, Cols                          uint16
	Strict                              bool
	Binds                               []string
}

func must(what string, err error) {
	if err != nil {
		fmt.Println("guest:", what, err)
	}
}

func main() {
	switch filepath.Base(os.Args[0]) {
	case "runner":
		runner()
	case "init":
		initMain()
	default:
		stub()
	}
}

func mount(src, dst, typ string, flags uintptr, data string) error {
	os.MkdirAll(dst, 0o755)
	return syscall.Mount(src, dst, typ, flags, data)
}

func vsock() *os.File {
	fd, err := syscall.Socket(40, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	must("socket", err)
	var a [16]byte // sockaddr_vm: family u16, reserved u16, port u32, cid u32
	binary.LittleEndian.PutUint16(a[0:], 40)
	binary.LittleEndian.PutUint32(a[4:], 5000)
	binary.LittleEndian.PutUint32(a[8:], 2)
	if _, _, e := syscall.Syscall(syscall.SYS_CONNECT, uintptr(fd), uintptr(unsafe.Pointer(&a)), 16); e != 0 {
		must("connect", e)
	}
	return os.NewFile(uintptr(fd), "vsock")
}

func writeOwned(path string, data []byte, mode, uid uint32) {
	os.MkdirAll(filepath.Dir(path), 0o755)
	os.Remove(path)
	must("write", os.WriteFile(path, data, os.FileMode(mode)))
	os.Chmod(path, os.FileMode(mode))
	os.Chown(path, int(uid), int(uid))
}

func initMain() {
	t0 := time.Now()
	os.Setenv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
	must("dev", mount("dev", "/dev", "devtmpfs", 0, ""))
	must("proc", mount("proc", "/proc", "proc", 0, ""))
	opt := map[string]string{}
	cmdline, _ := os.ReadFile("/proc/cmdline")
	for _, w := range strings.Fields(string(cmdline)) {
		k, v, _ := strings.Cut(w, "=")
		opt[k] = v
	}
	self, _ := os.ReadFile("/proc/self/exe")
	policy, _ := os.ReadFile("/tool.aabin")
	disk := func(i int) string {
		d := "/dev/vd" + string(rune('a'+i))
		if v := opt[fmt.Sprintf("mk.verity%d", i)]; v != "" {
			dev, err := verity(i, d, v)
			must("verity", err)
			return dev // empty after an error, so nothing is mounted without the check
		}
		return d
	}
	base := ""
	var names, tools []string
	if opt["mk.root"] == "disk" {
		base = disk(0)
	}
	for i, n := range strings.Split(opt["mk.tools"], ",") {
		if n != "" {
			names, tools = append(names, n), append(tools, disk(i+1))
		}
	}
	if opt["mk.root"] == "disk" {
		must("ro", mount(base, "/ro", "squashfs", syscall.MS_RDONLY, ""))
		must("rw", mount("rw", "/rw", "tmpfs", 0, ""))
		os.MkdirAll("/rw/up", 0o755)
		os.MkdirAll("/rw/work", 0o755)
		must("overlay", mount("root", "/new", "overlay", 0, "lowerdir=/ro,upperdir=/rw/up,workdir=/rw/work"))
		must("dev", mount("/dev", "/new/dev", "", syscall.MS_MOVE, ""))
		must("proc", mount("/proc", "/new/proc", "", syscall.MS_MOVE, ""))
		os.Remove("/init")
		os.Chdir("/new")
		must("move", syscall.Mount(".", "/", "", syscall.MS_MOVE, ""))
		must("chroot", syscall.Chroot("."))
		os.Chdir("/")
	}
	must("sys", mount("sys", "/sys", "sysfs", 0, ""))
	must("tmp", mount("tmp", "/tmp", "tmpfs", 0, "mode=1777"))
	must("run", mount("run", "/run", "tmpfs", 0, "mode=755"))
	must("homes", mount("homes", "/homes", "tmpfs", 0, "mode=700"))
	must("mac", mount("mac", "/mnt/mac", "virtiofs", 0, ""))
	for i, n := range names {
		must("tool "+n, mount(tools[i], "/opt/tools/"+n, "squashfs", syscall.MS_RDONLY, ""))
	}
	os.Mkdir("/mk", 0o755)
	must("copy", os.WriteFile("/mk/guest", self, 0o755))
	os.Symlink("guest", "/mk/stub")
	os.Symlink("guest", "/mk/runner")
	os.Remove("/etc/resolv.conf")
	os.WriteFile("/etc/resolv.conf", []byte("nameserver 127.0.0.53\noptions timeout:5\n"), 0o644)
	os.WriteFile("/etc/hosts", []byte("127.0.0.1 localhost\n::1 localhost\n"), 0o644)
	// Scripts and Mac programs in the caller's folders start on the Mac. ELF files are not covered here.
	if err := mount("binfmt", "/proc/sys/fs/binfmt_misc", "binfmt_misc", 0, ""); err == nil {
		os.Symlink("guest", "/mk/binfmt")
		must("binfmt", os.WriteFile("/proc/sys/fs/binfmt_misc/register", []byte(":script:M::#!::/mk/binfmt:"), 0o200))
		must("binfmt", os.WriteFile("/proc/sys/fs/binfmt_misc/register", []byte(":machofat:M::\\xca\\xfe\\xba\\xbe::/mk/binfmt:"), 0o200))
		must("binfmt", os.WriteFile("/proc/sys/fs/binfmt_misc/register", []byte(":macho:M::\\xcf\\xfa\\xed\\xfe::/mk/binfmt:"), 0o200))
	} else {
		must("binfmt_misc", err)
	}
	if policy != nil && opt["mk.aa"] != "off" {
		must("security", mount("security", "/sys/kernel/security", "securityfs", 0, ""))
		must("rule", os.WriteFile("/sys/kernel/security/apparmor/.replace", policy, 0o200))
	}
	c := frame.New(vsock())
	var mu sync.Mutex
	runs := map[uint32]*frame.Conn{}
	live := map[string]int{}
	saved := map[string]string{}
	pinned := map[string]*os.File{}
	used := time.Time{}
	go func() { // give memory back when nothing runs
		var done time.Time
		for {
			time.Sleep(500 * time.Millisecond)
			mu.Lock()
			if len(runs) == 0 && used != done && time.Since(used) > time.Second {
				done = used
				for k, f := range pinned {
					f.Close()
					delete(pinned, k)
				}
				os.WriteFile("/proc/sys/vm/drop_caches", []byte("3"), 0o200)
				debug.FreeOSMemory()
				os.WriteFile("/proc/sys/vm/compact_memory", []byte("1"), 0o200)
			}
			mu.Unlock()
		}
	}()
	c.Send(frame.Ready, 0, 0, []byte(fmt.Sprintf("%d", time.Since(t0).Milliseconds())))
	for {
		m, err := c.Read()
		if err != nil {
			syscall.Reboot(syscall.LINUX_REBOOT_CMD_POWER_OFF)
		}
		switch m.Type {
		case frame.File:
			n := binary.BigEndian.Uint32(m.P)
			var f struct {
				Path      string
				Mode, Uid uint32
				Append    bool
			}
			json.Unmarshal(m.P[4:4+n], &f)
			data := m.P[4+n:]
			if f.Append {
				old, _ := os.ReadFile(f.Path)
				data = append(old, data...)
			}
			writeOwned(f.Path, data, f.Mode, f.Uid)
		case frame.Stubs:
			var s struct {
				ID    string
				Names []string
			}
			json.Unmarshal(m.P, &s)
			d := "/stubs/" + s.ID
			os.MkdirAll(d, 0o755)
			for _, n := range s.Names {
				os.Symlink("/mk/stub", d+"/"+n)
			}
		case frame.Home:
			n := int(binary.BigEndian.Uint16(m.P))
			name := string(m.P[2 : 2+n])
			must("untar", untar(m.P[2+n:], "/homes/"+name))
			saved[name] = digest("/homes/" + name)
		case frame.Run:
			var r RunReq
			json.Unmarshal(m.P, &r)
			// Shared folders are cached for one second. Forget them if a run used them in that time. Pinned programs stay in memory.
			mu.Lock()
			if len(runs) > 0 || time.Since(used) < 1100*time.Millisecond {
				os.WriteFile("/proc/sys/vm/drop_caches", []byte("2"), 0o200)
			}
			if pinned[r.Bin] == nil {
				pinned[r.Bin], _ = os.Open(r.Bin)
			}
			mu.Unlock()
			home := "/homes/" + r.Name
			os.MkdirAll(home, 0o700)
			os.Chown(home, int(r.Uid), int(r.Uid))
			fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
			must("pair", err)
			mine, theirs := os.NewFile(uintptr(fds[0]), "run"), os.NewFile(uintptr(fds[1]), "run")
			cmd := &exec.Cmd{Path: "/mk/guest", Args: []string{"runner"}, ExtraFiles: []*os.File{theirs}, Stdout: os.Stdout, Stderr: os.Stderr, Env: []string{"PATH=/usr/bin:/usr/sbin", "GOMAXPROCS=2"},
				SysProcAttr: &syscall.SysProcAttr{Cloneflags: syscall.CLONE_NEWNS | syscall.CLONE_NEWPID | syscall.CLONE_NEWNET | syscall.CLONE_NEWIPC | syscall.CLONE_NEWUTS}}
			if err := cmd.Start(); err != nil {
				c.Send(frame.Err, m.Run, 0, []byte("mintkeep: "+err.Error()+"\n"))
				c.JSON(frame.Exit, m.Run, 0, map[string]int{"code": 126})
				continue
			}
			theirs.Close()
			rc := frame.New(mine)
			mu.Lock()
			runs[m.Run] = rc
			live[r.Name]++
			mu.Unlock()
			rc.Send(frame.Run, m.Run, 0, m.P)
			go func(id uint32) {
				var exit []byte
				for {
					f, err := rc.Read()
					if err != nil {
						break
					}
					if f.Type == frame.Exit { // sent on only after the home folder is saved
						exit = f.P
						break
					}
					c.Send(f.Type, id, f.Stream, f.P) // the run id is ours: a run can't speak for another one
				}
				mine.Close()
				cmd.Process.Kill()
				cmd.Wait()
				mu.Lock()
				delete(runs, id)
				live[r.Name]--
				used = time.Now()
				last := live[r.Name] == 0
				if d := digest(home); last && d != saved[r.Name] {
					saved[r.Name] = d
					if t := tarHome(home); t != nil {
						p := binary.BigEndian.AppendUint16(nil, uint16(len(r.Name)))
						c.Send(frame.Home, 0, 0, append(append(p, r.Name...), t...))
					}
				}
				mu.Unlock()
				if exit == nil {
					exit = []byte(`{"code":137}`)
				}
				c.Send(frame.Exit, id, 0, exit)
			}(m.Run)
		default:
			mu.Lock()
			rc := runs[m.Run]
			mu.Unlock()
			if rc != nil {
				rc.Send(m.Type, m.Run, m.Stream, m.P)
			}
		}
	}
}

func skip(rel string) bool { return rel == ".cache" || rel == ".npm" || rel == "Library/Caches" }

func digest(root string) string {
	var b strings.Builder
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		rel, _ := filepath.Rel(root, p)
		if err != nil || d.IsDir() {
			if skip(rel) {
				return filepath.SkipDir
			}
			return nil
		}
		if i, err := d.Info(); err == nil && i.Size() > 0 {
			fmt.Fprintln(&b, rel, i.Size(), i.ModTime().UnixNano(), i.Mode())
		}
		return nil
	})
	return b.String()
}

func tarHome(root string) []byte {
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	t := tar.NewWriter(z)
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		rel, _ := filepath.Rel(root, p)
		if err != nil || rel == "." {
			return nil
		}
		if d.IsDir() && skip(rel) {
			return filepath.SkipDir
		}
		i, err := d.Info()
		if err != nil || !(i.Mode().IsRegular() || i.IsDir() || i.Mode()&os.ModeSymlink != 0) {
			return nil
		}
		link, _ := os.Readlink(p)
		h, _ := tar.FileInfoHeader(i, link)
		h.Name = rel
		t.WriteHeader(h)
		if i.Mode().IsRegular() {
			f, err := os.Open(p)
			if err == nil {
				io.CopyN(t, f, i.Size())
				f.Close()
			}
		}
		return nil
	})
	t.Close()
	z.Close()
	return b.Bytes()
}

func untar(data []byte, root string) error {
	z, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return err
	}
	os.MkdirAll(root, 0o700)
	t := tar.NewReader(z)
	for {
		h, err := t.Next()
		if err != nil {
			return nil
		}
		p := filepath.Join(root, h.Name)
		switch h.Typeflag {
		case tar.TypeDir:
			os.MkdirAll(p, h.FileInfo().Mode().Perm())
		case tar.TypeSymlink:
			os.Symlink(h.Linkname, p)
		default:
			f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, h.FileInfo().Mode().Perm())
			if err == nil {
				io.Copy(f, t)
				f.Close()
			}
		}
		os.Lchown(p, h.Uid, h.Gid)
		if h.Typeflag != tar.TypeSymlink {
			os.Chtimes(p, h.ModTime, h.ModTime)
		}
	}
}
