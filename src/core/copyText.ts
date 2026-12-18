// Short single-line text only: the only secret the UI holds is the vault key it shows for copying. Browser-safe.
import type { CopyTextResult } from "../shared/types";

const MAX = 200;

type Write = (text: string) => boolean | Promise<boolean>;

export async function copyText(text: string, write: Write): Promise<CopyTextResult> {
  if (!text || text.length > MAX || /[\r\n]/.test(text)) return { ok: false, code: "invalid", message: "Nothing to copy." };
  return putOnClipboard(text, write);
}

/** Looked up in the app's own log (already redacted), so the UI can't put other text on the clipboard. */
export async function copyBlockedCommand(text: string | undefined, write: Write): Promise<CopyTextResult> {
  if (!text) return { ok: false, code: "invalid", message: "That line is gone (the log keeps the last 100)." };
  return putOnClipboard(text, write);
}

/** Looked up by id, so the UI can't put other text on the clipboard. */
export async function copyAgentPolicy(text: string | undefined, write: Write): Promise<CopyTextResult> {
  if (!text) return { ok: false, code: "invalid", message: "That policy is gone (the log keeps the last 100)." };
  let pretty: string;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return { ok: false, code: "invalid", message: "Nothing to copy." };
  }
  return putOnClipboard(pretty, write);
}

export async function putOnClipboard(text: string, write: Write): Promise<CopyTextResult> {
  let copied: boolean;
  try {
    copied = await write(text);
  } catch {
    copied = false;
  }
  return copied ? { ok: true } : { ok: false, code: "clipboard_failed", message: "Couldn't put it on the clipboard." };
}
