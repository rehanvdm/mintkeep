import Electrobun, { ApplicationMenu, BrowserView, BrowserWindow, Dock, GlobalShortcut, Tray, Updater, Utils, type MenuItemConfig } from "electrobun/bun";
import { execFile } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { focusWebview } from "./focusWebview";
import { showTrayMenu } from "./trayMenuWin";
import { setWindowIcon } from "./windowIcon";
import { createBackend, type BackendOptions } from "../core/backend";
import { fixtureIo } from "../core/fixtureIo";
import { AlreadyRunningError } from "../core/ipc/server";
import { trayMenu, type TrayAction, type TrayItem } from "../core/trayMenu";
import type { UpdaterPort } from "../core/updates";
import type { ChangeEvent } from "../shared/api";
import { RPC_TIMEOUT_MS, type AppRPCSchema } from "../shared/rpcSchema";
import type { AppState, RecentVisit } from "../shared/types";

const env = process.env;
const mode = env.MINTKEEP_MODE === "fixture" ? "fixture" : "real";
const mac = process.platform === "darwin";
const title = mode === "fixture" ? "MintKeep (fixtures)" : "MintKeep";
let promptCount = 0;
const windowTitle = () => (promptCount && !mac ? `(${promptCount}) ${title}` : title);

const soundFile = join(import.meta.dir, "..", "sounds", "prompt.wav");
const SOUND: Record<string, [string, string[]]> = {
  darwin: ["afplay", [soundFile]],
  win32: ["powershell", ["-NoProfile", "-Command", `(New-Object Media.SoundPlayer '${soundFile.replaceAll("'", "''")}').PlaySync()`]],
  // PipeWire and PulseAudio have paplay; plain ALSA has aplay.
  linux: ["paplay", [soundFile]],
};
const promptAlert: BackendOptions["promptAlert"] = {
  sound(why) {
    if (why === "prompt" ? focusedAtPrompt : focused) return;
    const s = SOUND[process.platform];
    if (s) execFile(s[0], s[1], (err) => err && process.platform === "linux" && execFile("aplay", ["-q", soundFile], () => {}));
  },
  badge(count) {
    promptCount = count;
    if (mac) Dock.setBadge(count ? String(count) : "");
    else win?.setTitle(windowTitle());
  },
};

const io: Pick<BackendOptions, "fetch" | "openUrl" | "openFirefox" | "readClipboard" | "writeClipboard" | "openPath" | "reg"> =
  mode === "fixture"
    ? fixtureIo(env)
    : {
        fetch: (url, init) => fetch(url, init),
        openUrl: (url) => Utils.openExternal(url),
        readClipboard: () => Utils.clipboardReadText(),
        writeClipboard: (text) => {
          Utils.clipboardWriteText(text);
          return true;
        },
      };

/** electrobun.config.ts copies the client to app/cli. */
function cliTarget(): BackendOptions["cliTarget"] {
  const script = join(import.meta.dir, "..", "cli", "mintkeep.js");
  if (!existsSync(script)) return undefined;
  const bun = process.execPath;
  if (mode === "fixture") return { bun, script };
  if (mac) {
    const bundle = bun.replace(/\/Contents\/MacOS\/[^/]+$/, "");
    return { bun, script, launch: bundle.endsWith(".app") ? ["open", "-a", bundle] : undefined };
  }
  const launcher = join(dirname(bun), process.platform === "win32" ? "launcher.exe" : "launcher");
  return { bun, script, launch: existsSync(launcher) ? [launcher] : undefined };
}

// Only release builds with a release URL baked in update. Dev builds and fixture mode never do.
const local = await Updater.getLocalInfo().catch(() => undefined);
const updater: UpdaterPort = {
  currentVersion: local?.version || "dev",
  supported: mode === "real" && Boolean(local?.baseUrl) && Boolean(local?.channel) && local?.channel !== "dev",
  async check() {
    const r = await Updater.checkForUpdate();
    return r.error ? { ok: false, message: r.error } : { ok: true, available: r.updateAvailable, version: r.version };
  },
  async download() {
    await Updater.downloadUpdate();
    const info = Updater.updateInfo();
    return info?.updateReady ? { ok: true } : { ok: false, message: info?.error || "the download didn't finish" };
  },
  apply: () => Updater.applyUpdate(),
};

let hotkey: string | null = null;
function setHotkey(next: string | null): boolean {
  if (hotkey) GlobalShortcut.unregister(hotkey);
  hotkey = null;
  if (!next) return true;
  if (!GlobalShortcut.register(next, () => show("palette"))) return false;
  hotkey = next;
  return true;
}

async function onReady() {
  // The page is up, so the WKWebView exists: give it the keyboard.
  focusWebview(win?.ptr, win?.webview?.ptr);
  setWindowIcon(win?.ptr);
  if (pendingShow) {
    backend.shell.show(pendingShow);
    pendingShow = undefined;
  }
  // Smoke test (scripts/smoke.ts): report counts only, never profile contents.
  if (env.MINTKEEP_SMOKE_READY_FILE) {
    const s = await backend.getState();
    // Async: the command connects back to this process's socket, so blocking here would deadlock.
    const status = s.cliTool.installed
      ? await new Promise<{ status: number; stdout: string; stderr: string }>((resolve) =>
          execFile(s.cliTool.path, ["status"], { timeout: 15_000 }, (err, stdout, stderr) =>
            resolve({ status: err ? Number(err.code ?? -1) : 0, stdout, stderr }),
          ),
        )
      : undefined;
    writeFileSync(
      env.MINTKEEP_SMOKE_READY_FILE,
      JSON.stringify({
        ready: true,
        mode,
        profiles: s.profiles.length,
        cli: s.cli.status,
        vault: s.vault.status,
        cliTool: s.cliTool.installed,
        cliToolStatus: status ? `${status.status}: ${(status.stdout || status.stderr).trim()}` : undefined,
        tray: tray.visible,
        trayItems: lastTrayLabels,
        hotkey,
        update: s.update.status,
      }),
    );
    if (env.MINTKEEP_SMOKE_QUIT) setTimeout(() => Utils.quit(), 300);
  }
}

const backend = createBackend({
  mode,
  env,
  home: homedir(),
  platform: process.platform,
  ...io,
  showNotification: mode === "real" ? (title, body) => Utils.showNotification({ title, body }) : undefined,
  promptAlert: mode === "real" ? promptAlert : undefined,
  onReady,
  cliTarget: cliTarget(),
  setHotkey,
  updater,
  version: updater.currentVersion,
  async chooseFile({ startingFolder, folders }) {
    const picked = await Utils.openFileDialog({
      startingFolder: startingFolder ?? homedir(),
      canChooseFiles: true,
      canChooseDirectory: folders,
      allowsMultipleSelection: false,
    });
    return picked[0]?.trim() || null;
  },
  openPath: mode === "fixture" ? io.openPath : (path) => Utils.openPath(path),
});
const { onChange, shell, ...requests } = backend;

// Closing the window keeps the app in the tray: credential_process needs it running.
let win: BrowserWindow | undefined;
let rpc: ReturnType<typeof createRpc> | undefined;
let pendingShow: ChangeEvent["show"];
/** `focusedAtPrompt`: `focused` just before a prompt brings the window to the front. */
let focused = false;
let focusedAtPrompt = false;

function createRpc() {
  return BrowserView.defineRPC<AppRPCSchema>({
    // Console sign-in waits on the AWS CLI (and maybe a prompt) and `ssoLogin` on the user's browser.
    maxRequestTime: RPC_TIMEOUT_MS,
    handlers: {
      requests: {
        ...requests,
        async getState() {
          const s = await requests.getState();
          setTrayMenu(s);
          return s;
        },
      },
    },
  });
}

function showWindow() {
  if (win) {
    win.show();
    win.activate();
    return;
  }
  rpc = createRpc();
  win = new BrowserWindow({
    title: windowTitle(),
    url: "views://mainview/index.html",
    frame: { width: 1040, height: 720, x: 160, y: 100 },
    rpc,
  });
  // Back from another app: the UI re-checks the clipboard for a console link and re-reads the AWS files.
  win.on("blur", () => {
    focused = false;
  });
  win.on("focus", () => {
    focused = true;
    try {
      rpc?.send.changed({ attention: false, focused: true });
    } catch {
      // The webview isn't up yet; it checks once it mounts.
    }
  });
  win.on("close", () => {
    win = undefined;
    focused = false;
    rpc = undefined;
    // Without a tray there'd be no way back: quit like a normal window app.
    if (!tray.visible) Utils.quit();
  });
}

function show(what: NonNullable<ChangeEvent["show"]>) {
  const fresh = !win;
  showWindow();
  if (fresh) pendingShow = what;
  else backend.shell.show(what);
}

onChange((e) => {
  try {
    rpc?.send.changed(e);
  } catch {
    // The webview isn't up yet; it reads the state (including prompts) once it mounts.
  }
  if (e.attention && !e.show) {
    focusedAtPrompt = focused;
    showWindow();
  }
  // From a command in a terminal. The hotkey and the tray show the window themselves.
  if (e.show?.startsWith("connect:")) {
    if (!win) pendingShow = e.show;
    showWindow();
  }
  refreshTraySoon();
});

const tray = new Tray({
  // Electrobun loads the Windows tray image with LoadImageW(IMAGE_ICON), which reads only .ico files.
  image: mac ? "views://tray/tray-mac.png" : process.platform === "win32" ? "views://tray/tray.ico" : "views://tray/tray.png",
  template: mac,
  width: 16,
  height: 16,
});
let lastTrayLabels: string[] = [];
// Windows shows its own tray menu (src/bun/trayMenuWin.ts), so Electrobun gets no menu there.
const win32 = process.platform === "win32";
let trayItems: TrayItem[] = [];
let trayTimer: ReturnType<typeof setTimeout> | undefined;

function setTrayMenu(s: AppState) {
  if (!tray.visible) return;
  const items = trayMenu(s);
  lastTrayLabels = items.map((i) => (i.type === "divider" ? "—" : i.label));
  trayItems = items;
  if (win32) return;
  tray.setMenu(
    items.map((i): MenuItemConfig => (i.type === "divider" ? { type: "divider" } : { type: "normal", label: i.label, action: i.action, data: i.data, enabled: i.enabled })),
  );
}

/** The UI doesn't refresh while the window is closed, so read the state here. */
function refreshTraySoon() {
  clearTimeout(trayTimer);
  trayTimer = setTimeout(() => void backend.getState().then(setTrayMenu, () => undefined), 300);
}

async function openRecent(r: RecentVisit) {
  const result = r.terminal ? await backend.openTerminal({ profile: r.profile }) : await backend.openConsole({ profile: r.profile, destination: r.url, label: r.label });
  if (!result.ok && result.code !== "cancelled") Utils.showNotification({ title: `Couldn't open ${r.label} for ${r.profile}`, body: result.message });
  refreshTraySoon();
}

const TRAY_ACTIONS: Record<TrayAction, (data: unknown) => void> = {
  open: () => showWindow(),
  palette: () => show("palette"),
  recent: (data) => void openRecent(data as RecentVisit),
  lock: () => void backend.lockVault(),
  unlock: () => show("unlock"),
  update: () => void backend.installUpdate(),
  quit: () => Utils.quit(),
};

tray.on("tray-clicked", (e) => {
  if (win32 && !e.data.action) {
    const picked = showTrayMenu(trayItems);
    if (picked) TRAY_ACTIONS[picked.action](picked.data);
    return;
  }
  const action = TRAY_ACTIONS[e.data.action as TrayAction];
  // Clicking the icon itself (Windows / Linux) has no action: show the window.
  if (action) action(e.data.data);
  else showWindow();
});

// macOS: the app menu (⌘Q, ⌘H) and an Edit menu, without which ⌘C / ⌘V / ⌘A don't reach the webview.
if (mac) {
  ApplicationMenu.setApplicationMenu([
    {
      submenu: [
        { role: "about" },
        { type: "divider" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "divider" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [{ role: "undo" }, { role: "redo" }, { type: "divider" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
    },
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }] },
  ]);
}

Electrobun.events.on("reopen", () => showWindow());

// One copy at a time: a second one brings the running copy to the front and quits.
const ipc = await shell.startIpc().catch((err: unknown) => err as Error);
if (ipc instanceof AlreadyRunningError) {
  console.error("MintKeep is already running: showing that copy. Quit it first to run this one.");
  await shell.showRunningCopy().catch(() => false);
  Utils.quit();
} else {
  if (ipc instanceof Error) console.error(`credential_process socket not started: ${ipc.message}`);
  showWindow();
  shell.start().catch((err) => console.error(`hotkey / updates not started: ${(err as Error).message}`));
  refreshTraySoon();
}
