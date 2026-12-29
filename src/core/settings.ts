// Nothing secret goes here, and nothing an agent could edit to get credentials: those settings are in the vault
// (shared/agentSecurity.ts).
import { readFile } from "node:fs/promises";
import { defaultEnvShell, isEnvShell, type EnvShell } from "../shared/envVars";
import { isConsoleBrowser, isHotkey, isRowClick, type ConsoleBrowserChoice, type RowClick } from "../shared/settings";
import { isTerminalChoice, type TerminalChoice } from "../shared/terminal";
import { isImportSource } from "../shared/imports";
import { isServiceId, type ServiceId, type ServiceLogin } from "../shared/tools";
import type { ImportSource } from "../shared/types";
import { writeFileAtomic } from "./awsConfig/write";

export interface Settings {
  clipboardLinks: boolean;
  envShell: EnvShell;
  rowClick: RowClick;
  terminal: TerminalChoice;
  /** null = off. */
  hotkey: string | null;
  autoUpdate: boolean;
  legacyDone: boolean;
  /** Settings → General still offers the import. */
  legacyHidden: boolean;
  importsDone: ImportSource[];
  importsHidden: ImportSource[];
  /** As typed, `~` allowed. null = default. */
  awsConfigFile: string | null;
  /** null = default. */
  awsCredentialsFile: string | null;
  /**
   * The user's own AWS CLI or Firefox paths are in the vault, so it's unlocked before their first use. Only a hint:
   * without it, the ones found automatically run.
   */
  ownTools: boolean;
  /** In ms. */
  awsBackupsSnoozedUntil: number | null;
  promptSound: boolean;
  /** Dock icon on macOS, window title elsewhere. */
  promptBadge: boolean;
  consoleBrowser: ConsoleBrowserChoice;
  /** Who each CLI tool's login is, to show while the vault is locked. The token itself is in the vault. */
  toolLogins: Partial<Record<ServiceId, ServiceLogin>>;
}

export const defaultSettings = (platform: string): Settings => ({
  clipboardLinks: true,
  envShell: defaultEnvShell(platform),
  rowClick: "none",
  terminal: "auto",
  // Off until the user picks one: common keys clash with other apps (⌘⇧Space is 1Password's).
  hotkey: null,
  autoUpdate: true,
  legacyDone: false,
  legacyHidden: false,
  importsDone: [],
  importsHidden: [],
  awsConfigFile: null,
  awsCredentialsFile: null,
  ownTools: false,
  awsBackupsSnoozedUntil: null,
  promptSound: true,
  promptBadge: true,
  consoleBrowser: "ask",
  toolLogins: {},
});

const pathOrNull = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

const importSources = (v: unknown) => (Array.isArray(v) ? v.filter(isImportSource) : []);

function toolLogins(v: unknown): Settings["toolLogins"] {
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(
    Object.entries(v as Record<string, Partial<ServiceLogin> | null>).flatMap(([id, l]) =>
      isServiceId(id) && typeof l?.at === "string" ? [[id, { at: l.at, ...(typeof l.who === "string" ? { who: l.who } : {}) }]] : [],
    ),
  );
}

/** Anything missing or invalid falls back to its default. */
export async function readSettings(path: string, platform: string): Promise<Settings> {
  const d = defaultSettings(platform);
  let data: Partial<Record<keyof Settings | "firefoxRemindAt", unknown>>;
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return d;
    data = parsed;
  } catch {
    return d;
  }
  return {
    clipboardLinks: data.clipboardLinks !== false,
    envShell: isEnvShell(data.envShell) ? data.envShell : d.envShell,
    rowClick: isRowClick(data.rowClick) ? data.rowClick : d.rowClick,
    terminal: isTerminalChoice(data.terminal) ? data.terminal : d.terminal,
    hotkey: isHotkey(data.hotkey) ? data.hotkey : null,
    autoUpdate: data.autoUpdate !== false,
    legacyDone: data.legacyDone === true,
    legacyHidden: data.legacyHidden === true,
    importsDone: importSources(data.importsDone),
    importsHidden: importSources(data.importsHidden),
    awsConfigFile: pathOrNull(data.awsConfigFile),
    awsCredentialsFile: pathOrNull(data.awsCredentialsFile),
    ownTools: data.ownTools === true,
    awsBackupsSnoozedUntil: typeof data.awsBackupsSnoozedUntil === "number" ? data.awsBackupsSnoozedUntil : null,
    promptSound: data.promptSound !== false,
    promptBadge: data.promptBadge !== false,
    // Up to 0.1.6, `firefoxRemindAt: null` was "Don't remind me" to set up Firefox.
    consoleBrowser: isConsoleBrowser(data.consoleBrowser) ? data.consoleBrowser : data.firefoxRemindAt === null ? "default" : d.consoleBrowser,
    toolLogins: toolLogins(data.toolLogins),
  };
}

export function writeSettings(path: string, settings: Settings): Promise<void> {
  return writeFileAtomic(path, JSON.stringify(settings, null, 2) + "\n", 0o600);
}
