// Electrobun 2.0.8 gives the Windows window no icon, so the title bar and taskbar show a blank one.
// This sets the icon from our own exe (scripts/winExe.ts writes it there at build time).
// shortcut: raw user32 through bun:ffi, drop it once Electrobun sets the window icon itself.
import { dlopen, FFIType, type Pointer } from "bun:ffi";

const WM_SETICON = 0x80;
const ICON_SMALL = 0;
const ICON_BIG = 1;

const win32 =
  process.platform === "win32"
    ? (() => {
        const user32 = dlopen("user32.dll", {
          IsWindow: { args: [FFIType.ptr], returns: FFIType.bool },
          SendMessageW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.u64], returns: FFIType.ptr },
        }).symbols;
        const shell32 = dlopen("shell32.dll", {
          ExtractIconExW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
        }).symbols;
        // Loaded once and kept for the life of the app: the window keeps using the handles.
        const big = new BigUint64Array(1);
        const small = new BigUint64Array(1);
        shell32.ExtractIconExW(Buffer.from(`${process.execPath}\0`, "utf16le"), 0, big, small, 1);
        return { user32, big: big[0]!, small: small[0]! };
      })()
    : undefined;

/** `window` is the HWND. */
export function setWindowIcon(window?: number | null): void {
  if (!win32 || !window || !win32.user32.IsWindow(window as Pointer)) return;
  if (win32.big) win32.user32.SendMessageW(window as Pointer, WM_SETICON, ICON_BIG, win32.big);
  if (win32.small) win32.user32.SendMessageW(window as Pointer, WM_SETICON, ICON_SMALL, win32.small);
}
