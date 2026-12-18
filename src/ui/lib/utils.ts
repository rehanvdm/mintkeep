import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { SsoLoginState } from "../../shared/types";

/** The website runs this UI in a browser, where 1Password, LastPass and Bitwarden would offer to fill its inputs. */
export const NO_PASSWORD_MANAGER = { "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "" };

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** 111122223333 → 1111-2222-3333 */
export function formatAccountId(id: string): string {
  return /^\d{12}$/.test(id) ? `${id.slice(0, 4)}-${id.slice(4, 8)}-${id.slice(8)}` : id;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "18:42" today, "Thu 18:42" on another day. */
export function formatTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

/** "https://acme.awsapps.com/start" → "acme.awsapps.com/start" */
export function shortUrl(url: string | undefined): string {
  return (url ?? "").replace(/^https:\/\//, "");
}

/** "<1m", "52m", "3h 10m", "12h". */
export function formatRemaining(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "<1m";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h}h ${min % 60}m` : `${h}h`;
}

/** "~/…" for a path in the home folder, so it fits. */
export function shortHome(path: string): string {
  return path.replace(/^(\/Users|\/home)\/[^/]+/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
}

/** No end time: the CLI renews the token itself. */
export function ssoLoginLabel(login: SsoLoginState): string {
  if (login.status === "signed-out") return "Signed out";
  return login.expiresAt ? `Signed in until ${formatTime(login.expiresAt)}` : "Signed in · renews automatically";
}

export const tooltipClass = "z-[60] max-w-80 rounded-md border bg-popover px-2.5 py-1.5 text-xs leading-normal font-normal text-popover-foreground shadow-lg";
