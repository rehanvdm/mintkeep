export type TerminalChoice =
  | "auto"
  | "terminal"
  | "iterm"
  | "ghostty"
  | "wezterm"
  | "kitty"
  | "alacritty"
  | "gnome-terminal"
  | "konsole"
  | "windows-terminal"
  | "powershell"
  | "custom";

export const TERMINALS: { id: Exclude<TerminalChoice, "auto" | "custom">; label: string; platforms: string[] }[] = [
  { id: "terminal", label: "Terminal", platforms: ["darwin"] },
  { id: "iterm", label: "iTerm2", platforms: ["darwin"] },
  { id: "ghostty", label: "Ghostty", platforms: ["darwin", "linux"] },
  { id: "wezterm", label: "WezTerm", platforms: ["darwin", "linux", "win32"] },
  { id: "kitty", label: "kitty", platforms: ["darwin", "linux"] },
  { id: "alacritty", label: "Alacritty", platforms: ["darwin", "linux", "win32"] },
  { id: "gnome-terminal", label: "GNOME Terminal", platforms: ["linux"] },
  { id: "konsole", label: "Konsole", platforms: ["linux"] },
  { id: "windows-terminal", label: "Windows Terminal", platforms: ["win32"] },
  { id: "powershell", label: "PowerShell", platforms: ["win32"] },
];

const CHOICES: readonly string[] = ["auto", "custom", ...TERMINALS.map((t) => t.id)];
export const isTerminalChoice = (v: unknown): v is TerminalChoice => typeof v === "string" && CHOICES.includes(v);

export const terminalLabel = (id: TerminalChoice) =>
  id === "auto" ? "Automatic" : id === "custom" ? "Custom command" : (TERMINALS.find((t) => t.id === id)?.label ?? id);

export interface TerminalOption {
  id: TerminalChoice;
  label: string;
  /** Always true for "auto" and "custom". */
  found: boolean;
}

export const TERMINAL_PLACEHOLDER = "{cmd}";
const MAX_COMMAND = 1000;

export function terminalCommandProblem(cmd: unknown): string | undefined {
  if (typeof cmd !== "string" || !cmd.trim()) return "Enter the command that opens your terminal.";
  if (cmd.length > MAX_COMMAND) return "That command is too long.";
  if (/[\r\n]/.test(cmd)) return "Use a single line.";
  if (!cmd.includes(TERMINAL_PLACEHOLDER)) return `Put ${TERMINAL_PLACEHOLDER} where the terminal takes the command to run, e.g. foot -e ${TERMINAL_PLACEHOLDER}.`;
  return undefined;
}

/** 48 hex characters. */
export const isTicket = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{48}$/.test(v);

/** Goes to stderr, so it shows but isn't eval'd. The website's demo shows it too. */
export function windowBanner(env: { profile: string; region?: string; expiresAt?: string }): string {
  const region = env.region ? ` (${env.region})` : "";
  const until = env.expiresAt ? `, valid until ${new Date(env.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  return `MintKeep · ${env.profile}${region}\nCredentials for this window only${until}. Type exit to close.\n\n`;
}
