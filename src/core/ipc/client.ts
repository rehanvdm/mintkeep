import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { PROTOCOL_VERSION, type IpcCall, type IpcResponse } from "./protocol";

export interface IpcClientOptions {
  socket: string;
  tokenFile: string;
  /** Credentials can wait for an unlock / MFA prompt in the app. */
  timeoutMs: number;
}

/** "not_running" when nothing listens or the token file is missing. */
export async function ipcRequest(call: IpcCall, opts: IpcClientOptions): Promise<IpcResponse> {
  let token: string;
  try {
    token = (await readFile(opts.tokenFile, "utf8")).trim();
  } catch {
    return { ok: false, code: "not_running", message: "MintKeep isn't running." };
  }
  return new Promise((resolve) => {
    let buf = "";
    let settled = false;
    const finish = (r: IpcResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, code: "timeout", message: "MintKeep didn't answer in time." }), opts.timeoutMs);
    const socket = createConnection(opts.socket);
    socket.once("connect", () => socket.write(JSON.stringify({ v: PROTOCOL_VERSION, token, ...call }) + "\n"));
    socket.on("error", (err: NodeJS.ErrnoException) => {
      const gone = err.code === "ENOENT" || err.code === "ECONNREFUSED";
      finish({ ok: false, code: gone ? "not_running" : "no_reply", message: gone ? "MintKeep isn't running." : `Couldn't reach MintKeep (${err.code}).` });
    });
    socket.setEncoding("utf8").on("data", (d: string) => (buf += d));
    socket.on("end", () => {
      try {
        finish(JSON.parse(buf.trim()) as IpcResponse);
      } catch {
        finish({ ok: false, code: "no_reply", message: "MintKeep closed the connection without an answer." });
      }
    });
  });
}
