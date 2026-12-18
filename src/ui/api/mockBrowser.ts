import { NO_ANSWER, type ConsoleBrowser } from "../../core/console";
import type { Api } from "../../shared/api";
import { HELP_LINKS, isHelpLink } from "../../shared/links";
import { opensInFirefox, type ConsoleBrowserChoice } from "../../shared/settings";
import { MOCK_FIREFOX } from "./mockMachine";
import type { MockOptions } from "./mockScenario";

export function createMockBrowser(d: {
  firefox: MockOptions["firefox"];
  ownFirefox(): string | null | undefined;
  settings(): { consoleBrowser: ConsoleBrowserChoice };
  log: { opened: string[]; calls: string[] };
  delayMs: number;
  colours(): Promise<NonNullable<ConsoleBrowser["colours"]>>;
}) {
  const firefoxPath = () => d.ownFirefox() ?? (d.firefox === "missing" ? undefined : MOCK_FIREFOX);

  async function browser(): Promise<ConsoleBrowser> {
    const { consoleBrowser } = d.settings();
    const found = firefoxPath();
    return {
      firefoxPath: opensInFirefox({ firefoxPath: found, consoleBrowser }) ? found : undefined,
      openFirefox: (_ff, link) => (d.log.opened.push(link), true),
      ...(consoleBrowser === "firefox" && {
        viaLocalLink: async (url, open) => ((await open(url)) ? "opened" : "not_opened"),
      }),
      colours: await d.colours(),
    };
  }

  const checkFirefox: Api["checkFirefox"] = async () => {
    d.log.calls.push("checkFirefox");
    await new Promise((r) => setTimeout(r, d.delayMs * 4));
    if (!firefoxPath()) return { ok: false, code: "firefox_missing", message: "MintKeep did not find Firefox. Install it, or set its path in Settings → Browser." };
    if (d.firefox === "no-addon") return { ok: false, code: "firefox_no_answer", message: NO_ANSWER };
    d.settings().consoleBrowser = "firefox";
    return { ok: true };
  };

  const openLink: Api["openLink"] = async ({ link }) => {
    d.log.calls.push(`openLink:${link}`);
    if (!isHelpLink(link)) return { ok: false, code: "invalid", message: "Unknown link." };
    d.log.opened.push(HELP_LINKS[link]);
    return { ok: true };
  };

  return { firefoxPath, browser, checkFirefox, openLink };
}
