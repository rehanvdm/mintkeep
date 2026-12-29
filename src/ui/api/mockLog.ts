// What the mock Api records and plays, for tests and the browser console: `window.__mkMock`.
import type { ToolAskKind, ToolId } from "../../shared/tools";

export interface MockToolRun {
  tool: ToolId;
  args: string[];
  /** Absent = typed by the user. */
  caller?: string;
  /** What it does that a rule can ask for. Default: "run". */
  kind?: ToolAskKind;
  what?: string;
  unattended?: boolean;
}

export interface MockLog {
  opened: string[];
  calls: string[];
  configText: string;
  credentialsText: string;
  /** By path. */
  backups: Record<string, string>;
  /** `caller` = under that agent. */
  requestCredentials(profile: string, caller?: string, scoped?: boolean): void;
  /** `wait: false`: unattended. */
  requestAgentAccess(profile: string, reason?: string, caller?: string, policy?: object | string, agentSession?: string, sessionName?: string, wait?: false): void;
  /** "ready" or the error code. */
  agentResults: string[];
  guardBlocked(block: { kind: "path" | "print" | "env"; caller?: string; tool?: string; what?: string; folder?: string; agentSession?: string }): void;
  /** "ok" or the error code. */
  cliResults: string[];
  /** A gh-mk, git-mk, ... command. */
  runTool(run: MockToolRun): void;
  /** "done", or why it was refused. */
  toolResults: string[];
  clipboard: string;
  metaText: string;
  copied: string[];
  terminals: { terminal: string; command: string; profile?: string; region?: string; expiresAt?: string }[];
  /** Restarts into a downloaded update. */
  installs: number;
  /** The native event: the webview's own focus event may not fire. */
  focusWindow(): void;
}

declare global {
  interface Window {
    __mkMock?: MockLog;
  }
}
