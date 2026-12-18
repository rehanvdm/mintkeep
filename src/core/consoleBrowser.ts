import type { Api } from "../shared/api";
import { choseFirefox, type ConsoleBrowserChoice } from "../shared/settings";
import type { Security } from "./agents/security";
import { NO_ANSWER, type ConsoleBrowser } from "./console";
import { containerUrl } from "./console/container";
import { localLink } from "./localLink";
import type { SettingsStore } from "./settingsStore";

const FIREFOX_READY_PAGE = `<!doctype html><html lang="en"><meta name="color-scheme" content="light dark"><title>Firefox is ready</title>
<body style="font:16px system-ui;display:grid;place-content:center;min-height:90vh;text-align:center"><h1 style="font-size:22px">Firefox is ready</h1><p>The add-on works. Close this tab and go back to MintKeep.</p></body></html>`;

export function createConsoleBrowser(d: {
  settings: Pick<SettingsStore, "get" | "save">;
  security: Pick<Security, "get">;
  ownToolsKnown(): Promise<void>;
  firefoxPath(): string | undefined;
  openFirefox: ConsoleBrowser["openFirefox"];
  colours(): Promise<NonNullable<ConsoleBrowser["colours"]>>;
  notify(): void;
  waitMs?: number;
}) {
  /** Does nothing when the user chose something else meanwhile. */
  async function move(from: ConsoleBrowserChoice, to: ConsoleBrowserChoice) {
    if (from === to || (await d.settings.get()).consoleBrowser !== from) return { ok: true as const };
    const saved = await d.settings.save({ consoleBrowser: to });
    d.notify();
    return saved;
  }

  async function consoleBrowser(): Promise<ConsoleBrowser> {
    await d.ownToolsKnown();
    const { consoleBrowser: choice, ownTools } = await d.settings.get();
    const found = d.firefoxPath();
    const chosen = choseFirefox(choice);
    // Firefox is gone: the setup dialog shows next time. After a cancelled unlock we only don't know the user's path.
    if (chosen && !found && !(ownTools && !(await d.security.get()))) await move(choice, "ask");
    return {
      firefoxPath: chosen ? found : undefined,
      openFirefox: d.openFirefox,
      colours: await d.colours(),
      ...(choice === "firefox" && {
        viaLocalLink: async (location: string, open: (url: string) => boolean | Promise<boolean>) => {
          const r = await localLink({ location }, open, { waitMs: d.waitMs, onLate: () => void move("ask", "firefox") });
          if (r === "no_answer") await move("firefox", "ask");
          return r;
        },
      }),
    };
  }

  const checkFirefox: Api["checkFirefox"] = async () => {
    await d.ownToolsKnown();
    const firefox = d.firefoxPath();
    if (!firefox) return { ok: false, code: "firefox_missing", message: "MintKeep did not find Firefox. Install it, or set its path in Settings → Browser." };
    const { consoleBrowser: before } = await d.settings.get();
    const failed = before === "firefox" ? "ask" : before;
    const r = await localLink({ html: FIREFOX_READY_PAGE }, (url) => d.openFirefox(firefox, containerUrl(url, "MintKeep")), {
      waitMs: d.waitMs,
      onLate: () => void move(failed, "firefox"),
    });
    if (r === "opened") return move(before, "firefox");
    await move(before, failed);
    return r === "no_answer" ? { ok: false, code: "firefox_no_answer", message: NO_ANSWER } : { ok: false, code: "open_failed", message: "Couldn't open Firefox." };
  };

  return { consoleBrowser, checkFirefox };
}
