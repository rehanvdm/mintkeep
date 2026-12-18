// Unix socket (owner-only file in an owner-only folder) or Windows named pipe, plus a per-start random token in an
// owner-only file.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, rm } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { writeFileAtomic } from "../awsConfig/write";
import { MAX_LINE_BYTES, parseRequest, type IpcCall, type IpcResponse } from "./protocol";

export interface IpcServer {
  close(): Promise<void>;
}

export interface IpcServerOptions {
  socket: string;
  tokenFile: string;
  platform: NodeJS.Platform;
  handle(call: IpcCall): Promise<IpcResponse>;
}

export class AlreadyRunningError extends Error {
  constructor() {
    super("Another copy of MintKeep is already running.");
    this.name = "AlreadyRunningError";
  }
}

export function isServing(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = createConnection(path);
    c.once("connect", () => (c.destroy(), resolve(true)));
    c.once("error", () => resolve(false));
  });
}

const sameToken = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function startIpcServer(opts: IpcServerOptions): Promise<IpcServer> {
  const win = opts.platform === "win32";
  if (await isServing(opts.socket)) throw new AlreadyRunningError();
  if (!win) await rm(opts.socket, { force: true }); // stale socket from a crash

  const token = randomBytes(32).toString("hex");
  await writeFileAtomic(opts.tokenFile, token + "\n", 0o600);

  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let buf = "";
    let done = false;
    const reply = (r: IpcResponse) => {
      if (!socket.destroyed) socket.end(JSON.stringify(r) + "\n");
    };
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      if (done) return;
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) {
        if (buf.length > MAX_LINE_BYTES) socket.destroy();
        return;
      }
      done = true;
      const req = parseRequest(buf.slice(0, nl));
      if (!req) return reply({ ok: false, code: "bad_request", message: "Bad request." });
      if (!sameToken(req.token, token)) return reply({ ok: false, code: "unauthorized", message: "Not allowed. Restart the app and try again." });
      const { v: _v, token: _sent, ...call } = req;
      opts.handle(call as IpcCall).then(reply, () => reply({ ok: false, code: "sts_failed", message: "MintKeep hit an internal error." }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.socket, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (!win) await chmod(opts.socket, 0o600);

  return {
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!win) await rm(opts.socket, { force: true });
      await rm(opts.tokenFile, { force: true });
    },
  };
}
