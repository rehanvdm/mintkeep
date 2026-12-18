// scripts/website.test.ts checks that the test IDs used here still exist in the app.
import { Bookmark, Bot, History, Layers, PackageOpen, Palette, Plus, Search, ShieldCheck, SquareTerminal } from "@lucide/vue";
import type { MockLog } from "../../../src/ui/api/mockLog";
import { AGENT_POLICY, AGENT_REASON, AGENT_TITLE, CHAT, CLIPBOARD } from "../../../video/demo";

export interface Line {
  kind: "you" | "tool" | "blocked" | "out" | "say" | "wait";
  text: string;
  args?: string;
  failed?: boolean;
}
export type AppWindow = Window & typeof globalThis & { __mkMock?: MockLog };

/** Each wait ends the demo when another one has started. */
export interface Player {
  wait(ms: number): Promise<void>;
  find(selector: string): Promise<HTMLElement>;
  click(selector: string): Promise<void>;
  type(selector: string, text: string): Promise<void>;
  win(): AppWindow;
  open(name: "Claude Code"): Promise<void>;
  back(): Promise<void>;
  /** Waits for the window that a click in the app opens (Firefox or Terminal). */
  opened(): Promise<void>;
  line(line: Line, after?: number): Promise<void>;
  /** A line that somebody types, at the empty prompt if there is one. */
  typed(text: string): Promise<void>;
  /** Doesn't wait. */
  prompt(): void;
  dropLine(): void;
  /** The mouse is yours: a click in the app no longer stops the demo. */
  handOver(): void;
  say(caption: string): void;
}

export interface Demo {
  label: string;
  icon: typeof Bot;
  caption: string;
  run: (p: Player) => Promise<void>;
  src?: string;
}

export const APP = "/demo/index.html?sso=vault&vault=unlocked&delay=80";
/** The SSO session is still with the AWS CLI, so it can move to the vault. */
const APP_PLAIN = "/demo/index.html?vault=unlocked&delay=80";

const APP_IMPORTS = `${APP}&imports=1`;

const id = (testid: string) => `[data-testid="${testid}"]`;
const inRow = (profile: string, testid: string) => `[data-profile="${profile}"] ${id(testid)}`;

async function find(p: Player) {
  await p.click(id("palette-button"));
  await p.type(id("palette-input"), "prod orders");
  await p.wait(900);
  (await p.find(id("palette-input"))).dispatchEvent(new (p.win().KeyboardEvent)("keydown", { key: "Enter", bubbles: true }));
  await p.opened();
}

async function accounts(p: Player) {
  // prod-admin has bookmarks, so its button opens a menu.
  await p.click(inRow("prod-admin", "open-firefox"));
  await p.click(id("console-menu-console"));
  await p.opened();
  await p.wait(1400);
  await p.back();
  await p.click(inRow("data-engineer", "open-firefox"));
  await p.opened();
}

/** Also runs after your own click on the button. */
export async function listBuckets(p: Player, profile: string) {
  const name = `acme-${profile.split("-")[0]}`;
  await p.wait(1200);
  await p.typed("aws s3 ls");
  await p.line({ kind: "out", text: `2024-03-11 09:42:17 ${name}-assets\n2025-01-20 14:05:51 ${name}-invoices\n2024-03-11 09:44:02 ${name}-logs\n2026-06-02 11:18:36 ${name}-reports` }, 400);
  p.prompt();
}

async function terminal(p: Player) {
  await p.click(inRow("staging-dev", "open-cli"));
  await p.opened();
  await listBuckets(p, "staging-dev");
}

async function bookmark(p: Player) {
  const mock = p.win().__mkMock!;
  mock.clipboard = CLIPBOARD;
  mock.focusWindow();
  await p.click(id("clipboard-save"));
  const profile = (await p.find(id("bookmark-profile"))) as HTMLSelectElement;
  await p.wait(700);
  profile.value = "prod-admin";
  profile.dispatchEvent(new (p.win().Event)("change", { bubbles: true }));
  await p.click(id("bookmark-save"));
  await p.wait(500);
  await p.click(inRow("prod-admin", "open-firefox"));
}

async function colour(p: Player) {
  // A row near the top: lower down, the app's window cuts off the menu.
  await p.click(inRow("prod-readonly", "profile-menu"));
  await p.click(id("menu-edit"));
  await p.click('[data-testid="colour-swatch"][data-colour="pink"]');
  await p.click(id("details-add-note"));
  await p.type(id("details-note"), "Tell #platform before a deploy.");
  await p.click(id("edit-save"));
}

async function vault(p: Player) {
  await p.click(inRow("prod-admin", "move-sso-to-vault"));
  await p.find(id("move-sso-targets"));
}

async function imports(p: Player) {
  await p.click(`[data-source="granted"] ${id("import-open")}`);
  await p.find(id("import-items"));
  await p.wait(1800);
  await p.click(id("import-submit"));
}

async function add(p: Player) {
  await p.click(id("add-profiles"));
  await p.click(id("add-menu-profiles"));
  await p.click(id("method-sso"));
  await p.wait(500);
  await p.click(id("session-continue"));
}

function block(p: Player) {
  p.win().__mkMock!.guardBlocked({ kind: "path", caller: "Claude Code", tool: "Read", what: "/Users/jane/.aws/credentials", folder: "orders", agentSession: CHAT });
}

function ask(p: Player) {
  p.win().__mkMock!.requestAgentAccess("prod-admin", AGENT_REASON, "Claude Code", AGENT_POLICY, CHAT, AGENT_TITLE);
}

async function agent(p: Player) {
  await p.open("Claude Code");
  await p.typed("Why did the orders deploy fail?");
  await p.line({ kind: "tool", text: "Read", args: "~/.aws/credentials", failed: true }, 500);
  block(p);
  await p.line({ kind: "blocked", text: "MintKeep guard: the files in ~/.aws are off limits." }, 1400);
  await p.line({ kind: "say", text: "I need the logs of the orders function. I will ask you for access." }, 1300);
  await p.line({ kind: "tool", text: "Bash", args: "mintkeep request --profile prod-admin --policy @policy.json" }, 600);
  await p.line({ kind: "wait", text: "Waiting for you in MintKeep" }, 1300);

  const mock = p.win().__mkMock!;
  p.handOver();
  ask(p);
  await p.find(id("agent-dialog"));
  await p.back();
  p.say("Your turn. Allow it or deny it.");
  while (!mock.agentResults.length) await p.wait(100);

  const allowed = mock.agentResults[0] === "ready";
  p.say(allowed ? "The agent has what you allowed, and nothing more." : "The agent got no access.");
  await p.wait(500);
  p.dropLine();
  await p.line({ kind: "out", text: allowed ? "prod-admin is ready: run `aws --profile prod-admin.agent …`." : "The user said no." }, 0);
  await p.open("Claude Code");
  await p.wait(700);
  if (!allowed) return p.line({ kind: "say", text: "I will not ask again. Can you paste the error from the logs here?" });
  await p.line({ kind: "tool", text: "Bash", args: "aws logs filter-log-events --profile prod-admin.agent …" }, 1200);
  await p.line({ kind: "out", text: "Task timed out after 3.00 seconds" }, 1000);
  await p.line({ kind: "say", text: "The orders function stops after 3 seconds, and it needs about 5. I can set its timeout to 10." });
}

async function log(p: Player) {
  block(p);
  ask(p);
  await p.wait(700);
  await p.click(id("agent-allow-once"));
  await p.click(id("settings-button"));
  await p.click(id("settings-nav-agent-activity"));
  const group = await p.find(id("agents-group-toggle"));
  if (group.ariaExpanded === "false") await p.click(id("agents-group-toggle"));
}

export const demos: Demo[] = [
  { label: "Two accounts at once", icon: Layers, caption: "Each profile gets its own Firefox container, in its own colour.", run: accounts },
  { label: "Open a terminal", icon: SquareTerminal, caption: "That window gets temporary credentials for staging-dev. No other window does.", run: terminal },
  { label: "Be the agent", icon: Bot, caption: "Claude Code wants to read your production logs.", run: agent },
  { label: "Read the log", icon: History, caption: "Each request, each answer and each block is in the log.", run: log },
  { label: "Save a bookmark", icon: Bookmark, caption: "Copy a console link. MintKeep offers to save it.", run: bookmark },
  { label: "Colour a profile", icon: Palette, caption: "Give a profile a colour and a note, so you can't miss it.", run: colour },
  { label: "Add profiles", icon: Plus, caption: "Sign in once, then pick your accounts and roles.", run: add },
  { label: "Move to the vault", icon: ShieldCheck, caption: "You see what changes first. Then click Move to vault.", run: vault, src: APP_PLAIN },
  { label: "Import from Granted", icon: PackageOpen, caption: "You see what comes in first. The keys go into the vault.", run: imports, src: APP_IMPORTS },
  { label: "Find anything", icon: Search, caption: "Type what you want. Enter signs you in and opens it.", run: find },
];
