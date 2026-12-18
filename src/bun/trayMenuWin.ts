// Electrobun 2.0.8 drops every Windows tray menu click (electrobun#649): its menus use MNS_NOTIFYBYPOS, so
// TrackPopupMenu returns item positions that Electrobun then looks up as command IDs. On Windows MintKeep shows
// its own menu when the icon is clicked.
// shortcut: raw user32 through bun:ffi, blocks Bun's JS thread while the menu is open. Drop it once #649 is fixed.
import { dlopen, FFIType, type Pointer } from "bun:ffi";
import type { TrayItem } from "../core/trayMenu";

const MF_GRAYED = 0x1;
const MF_SEPARATOR = 0x800;
const TPM_RIGHTBUTTON = 0x2;
const TPM_BOTTOMALIGN = 0x20;
const TPM_NONOTIFY = 0x80;
const TPM_RETURNCMD = 0x100;
const WM_NULL = 0;

const user32 =
  process.platform === "win32"
    ? dlopen("user32.dll", {
        CreatePopupMenu: { args: [], returns: FFIType.ptr },
        AppendMenuW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr], returns: FFIType.bool },
        TrackPopupMenu: { args: [FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
        DestroyMenu: { args: [FFIType.ptr], returns: FFIType.bool },
        GetCursorPos: { args: [FFIType.ptr], returns: FFIType.bool },
        SetForegroundWindow: { args: [FFIType.ptr], returns: FFIType.bool },
        PostMessageW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.u64], returns: FFIType.bool },
        CreateWindowExW: {
          args: [FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
          returns: FFIType.ptr,
        },
      }).symbols
    : undefined;

const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
// The menu's owner. It must belong to this thread, and stays hidden.
let owner: Pointer | null = null;

export function showTrayMenu(items: TrayItem[]): Extract<TrayItem, { type: "normal" }> | undefined {
  if (!user32) return undefined;
  owner ??= user32.CreateWindowExW(0, wide("STATIC"), wide("MintKeep"), 0, 0, 0, 0, 0, null, null, null, null) as Pointer | null;
  const menu = user32.CreatePopupMenu();
  if (!owner || !menu) return undefined;
  try {
    // Command IDs are the item index + 1, because 0 means "nothing picked".
    items.forEach((item, i) => {
      if (item.type === "divider") user32.AppendMenuW(menu, MF_SEPARATOR, 0, null);
      else user32.AppendMenuW(menu, item.enabled === false ? MF_GRAYED : 0, i + 1, wide(item.label.replaceAll("&", "&&")));
    });
    const point = new Int32Array(2);
    user32.GetCursorPos(point);
    // Without this the menu stays open when the user clicks somewhere else.
    user32.SetForegroundWindow(owner);
    const picked = user32.TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, point[0]!, point[1]!, 0, owner, null);
    user32.PostMessageW(owner, WM_NULL, 0, 0);
    const item = items[picked - 1];
    return item?.type === "normal" ? item : undefined;
  } finally {
    user32.DestroyMenu(menu);
  }
}
