// What MintKeep must know about each CLI. A new CLI needs one entry in TOOLS (and in src/shared/tools.ts), one download
// in sandbox/build.ts, and its service in SERVICES when it has another login.
//
// A CLI never gets the real token. It gets a placeholder that works for one run, and the proxy puts the token in the
// request, only for the hosts in `swap`.
import type { ServiceId, ToolAskKind, ToolId } from "../../shared/tools";

export interface ToolRequest {
  method: string;
  host: string;
  /** Without the query. */
  path: string;
  query: URLSearchParams;
  /** Only for the paths in `readsBody`. */
  body?: string;
}

export interface Asks {
  kind: Exclude<ToolAskKind, "run">;
  what: string;
}

export interface ServiceSpec {
  id: ServiceId;
  /** The hosts that get the token. */
  swap: string[];
  /** Other hosts that the CLI can connect to: "*.example.com", or "*:443" for any host on that port. */
  hosts: string[];
  /** The request must be read first to know what it does. */
  readsBody?(req: ToolRequest): boolean;
  /** undefined = it only reads. */
  asks(req: ToolRequest): Asks | undefined;
  /** An answer in the form that the CLI shows to the user. */
  refusal(message: string): object;
  /** Checks a new token. `who` is for the UI. */
  whoami: { url: string; init(token: string): RequestInit; who(body: unknown): string | undefined };
}

export interface ToolSpec {
  id: ToolId;
  service: ServiceId;
  bin: string;
  /** The disk image. Absent = it is in the base image. */
  image?: string;
  /** Arguments that go first. */
  args?: string[];
  /** Every other program starts on the Mac. git needs its own parts, so it is not strict. */
  strict: boolean;
  /** `{{placeholder}}` and `{{basic}}` are filled in for each run. Left out when there is no login. */
  login: Record<string, string>;
  env?: Record<string, string>;
  /** Settings from the caller's environment that the CLI gets: a name, or "PREFIX_*". Never its token variables. */
  pass: string[];
  /** It takes values from the environment by name (`--build-arg NAME`), so those go in too. */
  passNamed?: boolean;
  /** These need no login and change nothing, so they need no vault and no question. */
  offline(args: string[]): boolean;
  /**
   * They change the CLI's own login, and MintKeep has that. `gh auth setup-git` would also write a path of the VM into the
   * user's git settings.
   */
  changesLogin(args: string[]): boolean;
  /** What does not work through the VM, and would hang or fail in an unclear way. A text = what to do. */
  cannot?(args: string[]): string | undefined;
}

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const field = (v: unknown, k: string) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined);

/** The name of the first mutation, "" for one without a name, undefined when the document only reads. */
export function graphqlMutation(body: string | undefined): string | undefined {
  let query: unknown;
  try {
    query = field(JSON.parse(body ?? ""), "query");
  } catch {
    return "";
  }
  if (typeof query !== "string") return "";
  // Without comments and texts, because those can hold any word. Then only the words outside every bracket count.
  const plain = query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|#[^\n]*/g, " ");
  let depth = 0;
  let top = "";
  for (const c of plain) {
    if ("{([".includes(c)) depth++;
    else if ("})]".includes(c)) depth--;
    else if (!depth) top += c;
    if ("{([})]".includes(c)) top += " ";
  }
  const m = /(?:^|\s)(mutation|subscription)(?:\s+(\w+))?/.exec(top);
  if (m) return m[2] ?? "";
  // Anything that is not plainly a query counts as a change.
  return /^\s*(?:(?:query|fragment)\b[\s\S]*)?$/.test(top) ? undefined : "";
}

const github: ServiceSpec = {
  id: "github",
  swap: ["api.github.com", "github.com", "uploads.github.com", "gist.github.com"],
  // Logs, artifacts and release files come from these, with links that GitHub signs.
  hosts: ["*.githubusercontent.com", "*.github.com", "*.blob.core.windows.net", "tuf-repo-cdn.sigstore.dev"],
  readsBody: (r) => r.method === "POST" && r.path === "/graphql",
  asks(r) {
    if (READS.has(r.method)) return undefined;
    if (r.path === "/graphql") {
      const name = graphqlMutation(r.body);
      return name === undefined ? undefined : { kind: "change", what: name ? `GraphQL ${name}` : "GraphQL change" };
    }
    if (r.method === "POST" && /^(gist\.)?github\.com$/.test(r.host) && r.path.endsWith("/git-upload-pack")) return undefined;
    if (r.path.endsWith("/git-receive-pack")) return { kind: "change", what: `Push to ${r.path.slice(1).replace(/(\.git)?\/git-receive-pack$/, "")}` };
    return { kind: "change", what: `${r.method} ${r.path}` };
  },
  refusal: (message) => ({ message }),
  whoami: {
    url: "https://api.github.com/user",
    init: (token) => ({ headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "MintKeep" } }),
    who: (b) => text(field(b, "login")),
  },
};

/** Everything else can have a secret in it: a log entry has the old and the new value of each one. */
const DOPPLER_NO_SECRETS = /^\/v3\/(me|workplace|logs|projects(\/project)?|environments(\/environment)?|configs(\/config(\/(secrets\/names|logs|tokens|ping))?)?)$/;

const doppler: ServiceSpec = {
  id: "doppler",
  swap: ["api.doppler.com"],
  hosts: ["cli.doppler.com"],
  asks(r) {
    const what = `${r.method} ${r.path}`;
    if (!READS.has(r.method)) return { kind: "change", what };
    if (DOPPLER_NO_SECRETS.test(r.path)) return undefined;
    const config = [r.query.get("project"), r.query.get("config")].filter(Boolean).join("/");
    return { kind: "secret", what: config ? `The secrets of ${config}` : what };
  },
  refusal: (message) => ({ messages: [message], success: false }),
  whoami: {
    url: "https://api.doppler.com/v3/me",
    init: (token) => ({ headers: { authorization: `Bearer ${token}`, accept: "application/json" } }),
    who: (b) => text(field(field(b, "workplace"), "name")) ?? text(field(b, "name")),
  },
};

const depot: ServiceSpec = {
  id: "depot",
  swap: ["api.depot.dev"],
  // A build goes to a machine that Depot picks, by its address, with a certificate for that build.
  hosts: ["*.depot.dev", "*:443"],
  asks(r) {
    if (READS.has(r.method)) return undefined;
    // Every call is a POST to /package.Service/Method.
    const method = /^\/[\w.]+\/(\w+)$/.exec(r.path)?.[1] ?? "";
    if (/^Get\w*(Token|Secret|Credential)/.test(method)) return { kind: "secret", what: method };
    // The Report calls are the progress of a build that CreateBuild started.
    if (/^(List|Get|BatchGet|Search|Count|Diff|Compare|Watch|Stream|Report(Build|Status|Timings))/.test(method)) return undefined;
    return { kind: "change", what: method || `${r.method} ${r.path}` };
  },
  refusal: (message) => ({ code: "permission_denied", message }),
  whoami: {
    url: "https://api.depot.dev/depot.cli.v1beta1.ProjectsService/ListProjects",
    init: (token) => ({ method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "connect-protocol-version": "1" }, body: "{}" }),
    who: (b) => {
      const n = field(b, "projects");
      return Array.isArray(n) ? `${n.length} ${n.length === 1 ? "project" : "projects"}` : undefined;
    },
  },
};

export const SERVICE_SPECS: Record<ServiceId, ServiceSpec> = { github, doppler, depot };

/** Without the command that it starts: `doppler run -- psql -h db` does not ask for help. */
const own = (args: string[]) => (args.includes("--") ? args.slice(0, args.indexOf("--")) : args);
const asksForHelp = (args: string[]) => !args.length || own(args).some((a) => a === "--help" || a === "-h" || a === "--version") || /^(help|version|completion|completions)$/.test(args[0]!);

const words = (args: string[]) => args.filter((a) => !a.startsWith("-"));
const isLoginOrLogout = (args: string[]) => /^(login|logout)$/.test(words(args)[0] ?? "");

export const TOOL_SPECS: Record<ToolId, ToolSpec> = {
  gh: {
    id: "gh",
    service: "github",
    image: "gh",
    bin: "/opt/tools/gh/gh",
    strict: true,
    login: { GH_TOKEN: "{{placeholder}}" },
    env: { GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1" },
    pass: ["GH_REPO", "GH_PAGER", "GH_EDITOR", "GH_BROWSER", "GH_FORCE_TTY", "GH_DEBUG", "GH_PROMPT_DISABLED", "GH_SPINNER_DISABLED", "GH_ACCESSIBLE_*", "GH_MDWIDTH", "GLAMOUR_STYLE"],
    // For `gh auth`, -h is the name of the host.
    offline: (args) => asksForHelp(words(args)[0] === "auth" ? args.filter((a) => a !== "-h") : args),
    changesLogin: (args) => /^auth (login|logout|refresh|setup-git|switch)\b/.test(words(args).join(" ")),
  },
  // Only the part of git that talks to github.com. The git of the Mac does the rest (sandbox/go/mk/git.go).
  git: {
    id: "git",
    service: "github",
    bin: "/usr/lib/git-core/git-remote-https",
    strict: false,
    login: { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_1: "http.extraHeader", GIT_CONFIG_VALUE_1: "Authorization: Basic {{basic}}" },
    env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*", GIT_TERMINAL_PROMPT: "0" },
    pass: ["GIT_DIR", "GIT_PROTOCOL", "GIT_TRACE*", "GIT_CURL_VERBOSE", "GIT_QUARANTINE_PATH"],
    offline: () => false,
    changesLogin: () => false,
  },
  doppler: {
    id: "doppler",
    service: "doppler",
    image: "doppler",
    bin: "/opt/tools/doppler/doppler",
    // Doppler gives up after 10 seconds, and MintKeep can wait longer for the user's answer.
    args: ["--no-timeout", "--no-check-version"],
    strict: true,
    login: { DOPPLER_TOKEN: "{{placeholder}}" },
    pass: ["DOPPLER_PROJECT", "DOPPLER_CONFIG", "DOPPLER_ENVIRONMENT", "DOPPLER_PASSPHRASE"],
    offline: asksForHelp,
    changesLogin: isLoginOrLogout,
    // The file is a named pipe, and the two ends of it would be on two computers.
    cannot: (args) => (own(args).some((a) => /^--mount(=|$)/.test(a)) ? "doppler-mk can't mount secrets as a file. Use `doppler-mk secrets download` or leave out --mount." : undefined),
  },
  depot: {
    id: "depot",
    service: "depot",
    image: "depot",
    bin: "/opt/tools/depot/depot",
    strict: true,
    login: { DEPOT_TOKEN: "{{placeholder}}" },
    env: { DEPOT_NO_UPDATE_NOTIFIER: "1", DEPOT_ERROR_TELEMETRY: "0", DEPOT_DISABLE_OTEL: "1" },
    pass: ["DEPOT_PROJECT_ID", "DEPOT_ORG_ID", "DEPOT_BUILD_PLATFORM", "DEPOT_NO_SUMMARY_LINK", "DOCKER_DEFAULT_PLATFORM", "SOURCE_DATE_EPOCH", "BUILDKIT_PROGRESS", "BUILDX_*"],
    passNamed: true,
    offline: asksForHelp,
    changesLogin: isLoginOrLogout,
  },
};

const EVERY_TOOL = /^(TERM|COLORTERM|LANG|LC_.*|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR(_FORCE)?|CI|COLUMNS|LINES|EDITOR|VISUAL|PAGER|LESS|BROWSER|DEBUG)$/;
/** Not even when an argument names them: a CLI's token comes from MintKeep. */
const isTokenOf = (spec: ToolSpec, name: string) => name in spec.login || /^(GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/.test(name);

/** The caller's settings that the CLI gets. Everything else stays outside, for example NODE_OPTIONS and LD_PRELOAD. */
export function passedEnv(spec: ToolSpec, env: Record<string, string>, args: string[]): Record<string, string> {
  const listed = (k: string) => EVERY_TOOL.test(k) || spec.pass.some((p) => (p.endsWith("*") ? k.startsWith(p.slice(0, -1)) : k === p));
  const named = new Set(spec.passNamed ? args.flatMap((a) => a.split(/[=,]/)) : []);
  return Object.fromEntries(Object.entries(env).filter(([k]) => !isTokenOf(spec, k) && (listed(k) || (named.has(k) && /^[A-Z][A-Z0-9_]*$/.test(k) && !/^(LD_|NODE_|PATH$|HOME$)/.test(k)))));
}

export function hostAllowed(spec: ServiceSpec, host: string, port: number): boolean {
  return spec.hosts.some((h) => {
    const [name, p] = h.split(":");
    if (p ? Number(p) !== port : port !== 443) return false;
    return name === "*" || name === host || (name!.startsWith("*.") && host.endsWith(name!.slice(1)));
  });
}
