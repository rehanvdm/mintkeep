// Each run has its own network: any name gets a fake address, and every TCP connection ends here and goes to MintKeep.
// So a CLI needs no proxy setting, and MintKeep sees the real host name.
package main

import (
	"encoding/binary"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"github.com/google/nftables"
	"github.com/google/nftables/binaryutil"
	"github.com/google/nftables/expr"
	"github.com/vishvananda/netlink"
	"golang.org/x/net/dns/dnsmessage"

	"mintkeep/sandbox/frame"
)

const fwdPort = 65001

func setupNet() error {
	lo, err := netlink.LinkByName("lo")
	if err != nil {
		return err
	}
	if err := netlink.LinkSetUp(lo); err != nil {
		return err
	}
	// Every address is local, so a connection to anywhere stays in this run.
	_, all, _ := net.ParseCIDR("0.0.0.0/0")
	if err := netlink.RouteAdd(&netlink.Route{LinkIndex: lo.Attrs().Index, Dst: all, Table: 255, Type: syscall.RTN_LOCAL, Scope: netlink.SCOPE_HOST}); err != nil {
		return fmt.Errorf("route: %w", err)
	}
	n, err := nftables.New()
	if err != nil {
		return err
	}
	t := n.AddTable(&nftables.Table{Family: nftables.TableFamilyIPv4, Name: "mk"})
	ch := n.AddChain(&nftables.Chain{Name: "out", Table: t, Type: nftables.ChainTypeNAT, Hooknum: nftables.ChainHookOutput, Priority: nftables.ChainPriorityNATDest})
	tcp := []expr.Any{&expr.Meta{Key: expr.MetaKeyL4PROTO, Register: 1}, &expr.Cmp{Op: expr.CmpOpEq, Register: 1, Data: []byte{6}}}
	redir := []expr.Any{&expr.Immediate{Register: 1, Data: binaryutil.BigEndian.PutUint16(fwdPort)}, &expr.Redir{RegisterProtoMin: 1}}
	notHere := []expr.Any{&expr.Payload{DestRegister: 1, Base: expr.PayloadBaseNetworkHeader, Offset: 16, Len: 1}, &expr.Cmp{Op: expr.CmpOpNeq, Register: 1, Data: []byte{127}}}
	n.AddRule(&nftables.Rule{Table: t, Chain: ch, Exprs: append(append(tcp, notHere...), redir...)})
	return n.Flush()
}

type names struct {
	mu   sync.Mutex
	ip   map[string]netip.Addr
	name map[netip.Addr]string
	next uint32
}

func (n *names) addr(host string) netip.Addr {
	n.mu.Lock()
	defer n.mu.Unlock()
	if a, ok := n.ip[host]; ok {
		return a
	}
	n.next++
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], 198<<24|18<<16|n.next)
	a := netip.AddrFrom4(b)
	n.ip[host], n.name[a] = a, host
	return a
}

func (n *names) dns() {
	c, err := net.ListenPacket("udp4", "127.0.0.53:53")
	if err != nil {
		must("dns", err)
		return
	}
	b := make([]byte, 1500)
	for {
		k, from, err := c.ReadFrom(b)
		if err != nil {
			return
		}
		var q dnsmessage.Message
		if q.Unpack(b[:k]) != nil || len(q.Questions) == 0 {
			continue
		}
		a := dnsmessage.Message{Header: dnsmessage.Header{ID: q.ID, Response: true, RecursionDesired: q.RecursionDesired, RecursionAvailable: true}, Questions: q.Questions[:1]}
		if q0 := q.Questions[0]; q0.Type == dnsmessage.TypeA {
			host := strings.ToLower(strings.TrimSuffix(q0.Name.String(), "."))
			a.Answers = []dnsmessage.Resource{{Header: dnsmessage.ResourceHeader{Name: q0.Name, Class: dnsmessage.ClassINET, TTL: 600}, Body: &dnsmessage.AResource{A: n.addr(host).As4()}}}
		}
		if p, err := a.Pack(); err == nil {
			c.WriteTo(p, from)
		}
	}
}

// Streams that this run has open to MintKeep.
type stream struct {
	win  *frame.Window
	in   chan []byte // bytes from MintKeep
	once sync.Once
}

func (s *stream) end() { s.once.Do(func() { close(s.in); s.win.Close() }) }

func (R *run) stream(id uint32) *stream {
	s := &stream{win: frame.NewWindow(), in: make(chan []byte, 65536)}
	R.mu.Lock()
	R.streams[id] = s
	R.mu.Unlock()
	return s
}

func (R *run) pipe(id uint32, s *stream, c *net.TCPConn) {
	done := make(chan struct{})
	go func() {
		b := make([]byte, 64*1024)
		for {
			n, err := c.Read(b)
			if n > 0 && (!s.win.Take(n) || R.c.Send(frame.Data, 0, id, b[:n]) != nil) {
				break
			}
			if err != nil {
				R.c.Send(frame.EOF, 0, id, nil)
				break
			}
		}
		close(done)
	}()
	for p := range s.in {
		if _, err := c.Write(p); err != nil {
			break
		}
		R.c.U32(frame.Ack, 0, id, uint32(len(p)))
	}
	c.CloseWrite()
	<-done
	c.Close()
	R.mu.Lock()
	delete(R.streams, id)
	R.mu.Unlock()
	R.c.Send(frame.Closed, 0, id, nil)
}

func (R *run) forward() {
	l, err := net.Listen("tcp4", fmt.Sprintf("0.0.0.0:%d", fwdPort))
	if err != nil {
		must("forward", err)
		return
	}
	for {
		s, err := l.Accept()
		if err != nil {
			return
		}
		c := s.(*net.TCPConn)
		raw, _ := c.SyscallConn()
		var sa [16]byte
		raw.Control(func(fd uintptr) {
			n := uint32(16)
			syscall.Syscall6(syscall.SYS_GETSOCKOPT, fd, 0, 80, uintptr(unsafe.Pointer(&sa)), uintptr(unsafe.Pointer(&n)), 0)
		})
		port := int(sa[2])<<8 | int(sa[3])
		ip := netip.AddrFrom4([4]byte(sa[4:8]))
		R.names.mu.Lock()
		host, ok := R.names.name[ip]
		R.names.mu.Unlock()
		if !ok {
			host = ip.String()
		}
		id := R.newID()
		st := R.stream(id)
		R.c.JSON(frame.Open, 0, id, map[string]any{"kind": "tcp", "host": host, "port": port})
		go R.pipe(id, st, c)
	}
}
