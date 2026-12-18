// Electrobun 2.0.8 never makes the macOS WKWebView the first responder, so no key reaches the page (⌘K, the
// shortcut recorder) until the user clicks in it.
// shortcut: raw Objective-C through bun:ffi, drop it once Electrobun focuses the webview itself.
import { dlopen, FFIType, type Pointer } from "bun:ffi";

const objc =
  process.platform === "darwin"
    ? (() => {
        const LIB = "/usr/lib/libobjc.A.dylib";
        // objc_msgSend needs the exact prototype of each method it calls, so it's bound once per prototype.
        const getter = dlopen(LIB, {
          sel_registerName: { args: [FFIType.cstring], returns: FFIType.ptr },
          objc_msgSend: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
        }).symbols;
        const onMain = dlopen(LIB, {
          objc_msgSend: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.bool], returns: FFIType.void },
        }).symbols.objc_msgSend;
        const sel = (name: string) => getter.sel_registerName(Buffer.from(`${name}\0`))!;
        return {
          getter: getter.objc_msgSend,
          onMain,
          nsView: sel("nsView"),
          perform: sel("performSelectorOnMainThread:withObject:waitUntilDone:"),
          makeFirstResponder: sel("makeFirstResponder:"),
        };
      })()
    : undefined;

/** `window` is the NSWindow, `webview` Electrobun's AbstractView around the WKWebView. */
export function focusWebview(window?: number | null, webview?: number | null): void {
  if (!objc || !window || !webview) return;
  const view = objc.getter(webview as Pointer, objc.nsView);
  if (!view) return;
  // AppKit only runs on the main thread; Bun's JS runs on another one.
  objc.onMain(window as Pointer, objc.perform, objc.makeFirstResponder, view, false);
}
