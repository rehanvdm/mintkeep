// Package frame: type u8, run u32, stream u32, len u32, payload. The same on every link.
package frame

import (
	"encoding/binary"
	"encoding/json"
	"io"
	"sync"
)

const (
	Run     = iota + 1 // host -> guest, JSON
	In                 // stdin bytes
	InEOF              //
	Out                // stdout bytes
	Err                // stderr bytes
	Exit               // JSON {code}
	Winch              // JSON {rows, cols}
	Sig                // u8 signal number
	Open               // JSON, opens a stream
	Data               // stream bytes, for kind exec the first byte is the fd
	EOF                // no more bytes from this side
	Closed             // the stream is gone, for kind exec JSON {code, files}
	Ack                // u32 bytes consumed. Stream 0: stdin or output
	File               // u32 header length, JSON header, bytes
	Ready              //
	Home               // u16 name length, name, tar.gz
	Stopped            // the CLI was stopped with Ctrl-Z
	_                  // free
	_                  // free
	Stubs              // JSON {id, names}
	ExecSig            // u8 signal for a host command
	_                  // free
	Want               // the CLI reads its input now
)

type Msg struct {
	Type        byte
	Run, Stream uint32
	P           []byte
}

type Conn struct {
	rw io.ReadWriter
	mu sync.Mutex
}

func New(rw io.ReadWriter) *Conn { return &Conn{rw: rw} }

func (c *Conn) Send(t byte, run, stream uint32, p []byte) error {
	b := make([]byte, 13+len(p))
	b[0] = t
	binary.BigEndian.PutUint32(b[1:], run)
	binary.BigEndian.PutUint32(b[5:], stream)
	binary.BigEndian.PutUint32(b[9:], uint32(len(p)))
	copy(b[13:], p)
	c.mu.Lock()
	defer c.mu.Unlock()
	_, err := c.rw.Write(b)
	return err
}

func (c *Conn) JSON(t byte, run, stream uint32, v any) error {
	p, _ := json.Marshal(v)
	return c.Send(t, run, stream, p)
}

func (c *Conn) U32(t byte, run, stream, v uint32) error {
	return c.Send(t, run, stream, binary.BigEndian.AppendUint32(nil, v))
}

func (c *Conn) Read() (m Msg, err error) {
	var h [13]byte
	if _, err = io.ReadFull(c.rw, h[:]); err != nil {
		return
	}
	m = Msg{h[0], binary.BigEndian.Uint32(h[1:]), binary.BigEndian.Uint32(h[5:]), make([]byte, binary.BigEndian.Uint32(h[9:]))}
	_, err = io.ReadFull(c.rw, m.P)
	return
}

func U32(p []byte) uint32 { return binary.BigEndian.Uint32(p) }

const Size = 1 << 20

// Window stops a sender after 1 MB that the other side has not used yet, so one slow reader can't block the link.
type Window struct {
	mu   sync.Mutex
	c    *sync.Cond
	left int
	gone bool
}

func NewWindow() *Window { w := &Window{left: Size}; w.c = sync.NewCond(&w.mu); return w }

func (w *Window) Take(n int) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	for w.left <= 0 && !w.gone {
		w.c.Wait()
	}
	w.left -= n
	return !w.gone
}
func (w *Window) Give(n int) { w.mu.Lock(); w.left += n; w.mu.Unlock(); w.c.Broadcast() }
func (w *Window) Close()     { w.mu.Lock(); w.gone = true; w.mu.Unlock(); w.c.Broadcast() }
