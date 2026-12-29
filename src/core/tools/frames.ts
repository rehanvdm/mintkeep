// The binary messages between the app, the VM and the `gh-mk` commands: type u8, run u32, stream u32, length u32, bytes.
// The same on every link. The other side is sandbox/go/frame/frame.go.
export const FRAME = {
  run: 1, // JSON
  in: 2,
  inEof: 3,
  out: 4,
  err: 5,
  exit: 6, // JSON {code}
  winch: 7,
  sig: 8, // u8
  open: 9, // JSON, opens a stream
  data: 10, // for a program on the Mac the first byte is the file number
  eof: 11,
  closed: 12,
  ack: 13, // u32 bytes that were used
  file: 14, // u32 header length, JSON header, bytes
  ready: 15,
  home: 16, // u16 name length, name, tar.gz
  stopped: 17,
  stubs: 20, // JSON {ID, Names}
} as const;

const HEADER = 13;
/** A CLI's whole settings folder goes in one message. */
export const MAX_FRAME = 256 << 20;

export function frame(type: number, run: number, stream: number, payload: Uint8Array | string = ""): Buffer {
  const p = typeof payload === "string" ? Buffer.from(payload) : payload;
  const b = Buffer.allocUnsafe(HEADER + p.byteLength);
  b[0] = type;
  b.writeUInt32BE(run, 1);
  b.writeUInt32BE(stream, 5);
  b.writeUInt32BE(p.byteLength, 9);
  b.set(p, HEADER);
  return b;
}

export function u32(n: number): Buffer {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(n);
  return b;
}

/** `[length of the text, u16][text][bytes]` */
export function named(name: string, bytes: Uint8Array): Buffer {
  const n = Buffer.from(name);
  const h = Buffer.allocUnsafe(2);
  h.writeUInt16BE(n.length);
  return Buffer.concat([h, n, bytes]);
}

/** Feed it the bytes as they arrive. Throws when a message is longer than `max`. */
export function frameReader(on: (type: number, run: number, stream: number, payload: Buffer) => void, max = MAX_FRAME) {
  let parts: Buffer[] = [];
  let have = 0;
  let need = HEADER;
  return (chunk: Uint8Array) => {
    parts.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    have += chunk.byteLength;
    if (have < need) return;
    let b = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
    for (;;) {
      if (b.length < HEADER) {
        need = HEADER;
        break;
      }
      const length = b.readUInt32BE(9);
      if (length > max) throw new Error("message too long");
      if (b.length < HEADER + length) {
        need = HEADER + length;
        break;
      }
      // A copy: the payload can wait in a queue, and the big buffer must not wait with it.
      on(b[0]!, b.readUInt32BE(1), b.readUInt32BE(5), Buffer.from(b.subarray(HEADER, HEADER + length)));
      b = b.subarray(HEADER + length);
    }
    parts = b.length ? [Buffer.from(b)] : [];
    have = b.length;
  };
}
