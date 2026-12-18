// Plain data, so it's testable: the shell turns it into Electrobun's menu.
import type { AppState, RecentVisit } from "../shared/types";

export type TrayAction = "open" | "palette" | "recent" | "lock" | "unlock" | "update" | "quit";

export type TrayItem = { type: "divider" } | { type: "normal"; label: string; action: TrayAction; enabled?: boolean; data?: RecentVisit };

export const TRAY_RECENTS = 5;

export function trayMenu(state: Pick<AppState, "recents" | "vault" | "update">): TrayItem[] {
  const item = (label: string, action: TrayAction, extra: Partial<Extract<TrayItem, { type: "normal" }>> = {}): TrayItem => ({ type: "normal", label, action, ...extra });
  const divider: TrayItem = { type: "divider" };
  const recents = state.recents.slice(0, TRAY_RECENTS).map((r) => item(`${r.label} · ${r.profile}`, "recent", { data: r }));
  const vault =
    state.vault.status === "unlocked" ? [item("Lock vault", "lock")] : state.vault.status === "locked" ? [item("Unlock vault…", "unlock")] : [];
  return [
    item("Open MintKeep", "open"),
    item("Command palette…", "palette"),
    ...(recents.length ? [divider, item("Recent", "open", { enabled: false }), ...recents] : []),
    ...(vault.length ? [divider, ...vault] : []),
    divider,
    ...(state.update.status === "ready" ? [item(`Restart to update to ${state.update.version}`, "update")] : []),
    item("Quit MintKeep", "quit"),
  ];
}
