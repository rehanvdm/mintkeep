// Fake GitHub, Doppler and Depot for fixture mode and the tests. They answer the real CLIs, accept only the made-up tokens
// below, and keep what a command changes until the app quits. Nothing here talks to a real service.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServiceId } from "../../shared/tools";
import { fakeGraphql, type FakeGraph } from "./fixtureGraphql";

export const FIXTURE_TOKENS: Record<ServiceId, string> = {
  github: "ghp_FIXTUREfixtureFIXTUREfixture00000001",
  doppler: "dp.pt.FIXTURE-fixture-00001",
  depot: "depot_user_FIXTUREfixtureFIXTUREfixture0001",
};

const NOW = "2026-01-15T09:30:00Z";
const LATER = "2026-01-15T10:00:00Z";

// Every header by hand: Bun adds the content type only when it sends an answer, and depot takes no charset in it.
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
const plain = (text: string, status: number, headers: Record<string, string> = {}) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

/* ---------- git ---------- */

const GIT = "/usr/bin/git";
const GIT_ENV = {
  PATH: "/usr/bin:/bin",
  HOME: "/nonexistent",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Octo Cat",
  GIT_AUTHOR_EMAIL: "octocat@example.invalid",
  GIT_COMMITTER_NAME: "Octo Cat",
  GIT_COMMITTER_EMAIL: "octocat@example.invalid",
  // The same commits every time.
  GIT_AUTHOR_DATE: NOW,
  GIT_COMMITTER_DATE: NOW,
};

function git(args: string[]) {
  const r = Bun.spawnSync([GIT, ...args], { env: GIT_ENV });
  if (r.exitCode) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

/** acme/demo with a branch for the open pull request. */
function makeRepository(root: string) {
  rmSync(root, { recursive: true, force: true });
  const [bare, work] = [join(root, "acme", "demo.git"), join(root, "work")];
  mkdirSync(join(root, "acme"), { recursive: true });
  git(["init", "-q", "--bare", "-b", "main", bare]);
  git(["-C", bare, "config", "http.receivepack", "true"]);
  git(["init", "-q", "-b", "main", work]);
  writeFileSync(join(work, "README.md"), "# demo\n\nA made-up project for MintKeep's fixture mode.\n");
  writeFileSync(join(work, "run.sh"), "#!/bin/sh\necho hello\n", { mode: 0o755 });
  git(["-C", work, "add", "."]);
  git(["-C", work, "commit", "-qm", "First commit"]);
  git(["-C", work, "push", "-q", bare, "main"]);
  git(["-C", work, "switch", "-qc", "faster-start"]);
  writeFileSync(join(work, "run.sh"), "#!/bin/sh\necho hello, faster\n", { mode: 0o755 });
  git(["-C", work, "commit", "-qam", "Start faster"]);
  git(["-C", work, "push", "-q", bare, "faster-start", "faster-start:refs/pull/7/head"]);
}

/** Runs git's own server program for one request. */
async function gitHttp(root: string, req: Request, url: URL): Promise<Response> {
  const p = spawn(GIT, ["http-backend"], {
    env: {
      ...GIT_ENV,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      REMOTE_USER: "octocat",
      REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers.get("content-type") ?? "",
      HTTP_CONTENT_ENCODING: req.headers.get("content-encoding") ?? "",
      GIT_PROTOCOL: req.headers.get("git-protocol") ?? "",
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  p.stdin.on("error", () => undefined);
  p.stdin.end(Buffer.from(await req.arrayBuffer()));
  const chunks: Buffer[] = [];
  for await (const c of p.stdout) chunks.push(c as Buffer);
  const out = Buffer.concat(chunks);
  const end = out.indexOf("\r\n\r\n");
  const headers = new Headers();
  let status = 200;
  for (const line of out.subarray(0, Math.max(end, 0)).toString().split("\r\n")) {
    const at = line.indexOf(": ");
    if (at < 0) continue;
    if (line.startsWith("Status")) status = parseInt(line.slice(at + 2));
    else headers.set(line.slice(0, at), line.slice(at + 2));
  }
  return new Response(new Uint8Array(out.subarray(end + 4)), { status: end < 0 ? 500 : status, headers });
}

/* ---------- GitHub ---------- */

const me = { login: "octocat", id: 1, node_id: "U_1", name: "Octo Cat", type: "User", html_url: "https://github.com/octocat" };
const REPO = "/repos/acme/demo";
const NOT_FOUND = { message: "Not Found", documentation_url: "https://docs.github.com/rest", status: "404" };

function github(root: string) {
  makeRepository(root);
  const issue = (number: number, title: string, body = "") => ({ number, title, body, state: "OPEN", id: `I_${number}`, url: `https://github.com/acme/demo/issues/${number}`, author: { login: "octocat", id: "U_1", name: "Octo Cat" }, labels: { nodes: [{ id: "L_1", name: "bug", color: "d73a4a", description: "" }], totalCount: 1 }, createdAt: NOW, updatedAt: LATER });
  const pull = (number: number, title: string, head: string, body = "") => ({ ...issue(number, title, body), id: `PR_${number}`, url: `https://github.com/acme/demo/pull/${number}`, headRefName: head, baseRefName: "main", headRepositoryOwner: { login: "acme" }, isDraft: false, isCrossRepository: false, mergeable: "MERGEABLE", additions: 1, deletions: 1 });
  const issues = [issue(3, "The start is slow", "It takes 2 seconds."), issue(5, "Add a dark mode")];
  const pulls = [pull(7, "Start faster", "faster-start", "Fixes #3")];
  const releases = [{ id: 1, tag_name: "v1.0.0", name: "v1.0.0", draft: false, prerelease: false, created_at: NOW, published_at: NOW, body: "The first release", html_url: "https://github.com/acme/demo/releases/tag/v1.0.0", url: `https://api.github.com${REPO}/releases/1`, upload_url: `https://uploads.github.com${REPO}/releases/1/assets{?name,label}`, tarball_url: "", zipball_url: "", author: me, assets: [] as Record<string, unknown>[] }];
  const files = new Map<string, Uint8Array>();
  const labels = [{ id: 1, node_id: "L_1", name: "bug", color: "d73a4a", description: "Something is broken", default: true }];
  let next = 8;

  const repository: FakeGraph = {
    id: "R_1", name: "demo", nameWithOwner: "acme/demo", owner: { id: "O_1", login: "acme" }, description: "A made-up project", url: "https://github.com/acme/demo",
    viewerPermission: "ADMIN", hasIssuesEnabled: true, hasWikiEnabled: false, isPrivate: true, visibility: "PRIVATE", isArchived: false, isFork: false, parent: null,
    defaultBranchRef: { name: "main", target: { oid: "0".repeat(40) } }, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, stargazerCount: 3, forkCount: 0,
    pushedAt: NOW, updatedAt: NOW, createdAt: NOW, primaryLanguage: { name: "Shell", color: "#89e051" }, issueTemplates: [], pullRequestTemplates: [],
    issue: (a) => issues.find((x) => x.number === a.number) ?? null,
    issueOrPullRequest: (a) => {
      const i = issues.find((x) => x.number === a.number);
      const p = pulls.find((x) => x.number === a.number);
      return i ? { __typename: "Issue", ...i } : p ? { __typename: "PullRequest", ...p } : null;
    },
    pullRequest: (a) => pulls.find((x) => x.number === a.number) ?? null,
    issues: () => ({ nodes: issues, totalCount: issues.length }),
    pullRequests: (a) => {
      const found = pulls.filter((p) => !a.headRefName || p.headRefName === a.headRefName);
      return { nodes: found, totalCount: found.length };
    },
    labels: () => ({ nodes: labels, totalCount: labels.length }),
    object: { text: "# demo\n" },
    releases: () => ({ nodes: releases.map((r) => ({ tagName: r.tag_name, name: r.name, isDraft: r.draft, isLatest: true, isPrerelease: r.prerelease, createdAt: r.created_at, publishedAt: r.published_at })) }),
  };
  const known = (a: Record<string, unknown>) => (a.owner === "acme" && a.name === "demo" ? repository : undefined);
  const input = (a: Record<string, unknown>) => (a.input ?? {}) as Record<string, string>;
  const graph: FakeGraph = {
    viewer: { ...me, id: "U_1", organizations: { nodes: [{ login: "acme" }], totalCount: 1 }, repositories: { nodes: [repository], totalCount: 1 } },
    repository: known,
    repositoryOwner: (a) => ({ login: a.login, id: "O_1", repositories: { nodes: a.login === "acme" ? [repository] : [], totalCount: a.login === "acme" ? 1 : 0 } }),
    search: () => ({ nodes: pulls.map((p) => ({ __typename: "PullRequest", ...p })), issueCount: pulls.length }),
    createIssue: (a) => {
      const made = issue(next++, input(a).title!, input(a).body);
      issues.unshift(made);
      return { issue: made };
    },
    createPullRequest: (a) => {
      const made = pull(next++, input(a).title!, input(a).headRefName!, input(a).body);
      pulls.unshift(made);
      return { pullRequest: made };
    },
    addComment: () => ({ commentEdge: { node: { url: "https://github.com/acme/demo/issues/3#issuecomment-1" } } }),
    closeIssue: (a) => {
      issues.find((x) => x.id === input(a).issueId)!.state = "CLOSED";
      return { issue: { id: input(a).issueId } };
    },
    closePullRequest: (a) => {
      pulls.find((x) => x.id === input(a).pullRequestId)!.state = "CLOSED";
      return { pullRequest: { id: input(a).pullRequestId } };
    },
  };

  async function rest(req: Request, path: string, url: URL): Promise<Response> {
    const route = `${req.method} ${path}`;
    const body = async () => (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const scopes = { "x-oauth-scopes": "gist, read:org, repo, workflow" };
    if (route === "GET /user") return json(me, 200, scopes);
    if (route === "GET /") return json({ current_user_url: "https://api.github.com/user" }, 200, scopes);
    if (route === "GET /user/repos") {
      // Two pages, so that --paginate has work.
      const page = Number(url.searchParams.get("page") ?? 1);
      return json([{ id: page, full_name: page === 1 ? "acme/demo" : "octocat/notes" }], 200, page === 1 ? { link: '<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=2>; rel="last"' } : {});
    }
    if (route === `GET ${REPO}`) return json({ id: 1, node_id: "R_1", name: "demo", full_name: "acme/demo", private: true, owner: { login: "acme" }, default_branch: "main", html_url: "https://github.com/acme/demo" });
    if (route === `GET ${REPO}/pulls/7`) {
      if (!/diff|patch/.test(req.headers.get("accept") ?? "")) return json({ number: 7, title: "Start faster", state: "open" });
      return new Response("diff --git a/run.sh b/run.sh\n--- a/run.sh\n+++ b/run.sh\n@@ -1,2 +1,2 @@\n #!/bin/sh\n-echo hello\n+echo hello, faster\n", { headers: { "content-type": "text/plain" } });
    }
    if (route === `GET ${REPO}/issues`) return json(issues.map((i) => ({ number: i.number, title: i.title, state: i.state.toLowerCase() })));
    if (route === `POST ${REPO}/issues`) {
      const b = await body();
      const made = issue(next++, String(b.title), String(b.body ?? ""));
      issues.unshift(made);
      return json({ number: made.number, title: made.title, html_url: made.url }, 201);
    }
    if (route === `GET ${REPO}/labels`) return json(labels);
    if (route === `POST ${REPO}/labels`) {
      const b = await body();
      const made = { id: next, node_id: `L_${next++}`, name: String(b.name), color: String(b.color), description: String(b.description ?? ""), default: false };
      labels.push(made);
      return json(made, 201);
    }
    if (route === `GET ${REPO}/releases/latest` || route === `GET ${REPO}/releases/tags/v1.0.0`) return json(releases.at(-1));
    if (route === `GET ${REPO}/releases`) return json(releases);
    if (route === `POST ${REPO}/releases`) {
      const b = await body();
      const id = next++;
      const made = { ...releases[0]!, id, tag_name: String(b.tag_name), name: String(b.name ?? b.tag_name), body: String(b.body ?? ""), draft: b.draft === true, html_url: `https://github.com/acme/demo/releases/tag/${String(b.tag_name)}`, url: `https://api.github.com${REPO}/releases/${id}`, upload_url: `https://uploads.github.com${REPO}/releases/${id}/assets{?name,label}`, assets: [] };
      releases.unshift(made);
      return json(made, 201);
    }
    const upload = /^POST \/repos\/acme\/demo\/releases\/(\d+)\/assets$/.exec(route);
    if (upload) {
      // The real one refuses an upload without its length.
      const length = req.headers.get("content-length");
      const data = new Uint8Array(await req.arrayBuffer());
      if (length !== String(data.length)) return json({ message: "Bad Content-Length" }, 400);
      const [id, name] = [next++, url.searchParams.get("name")!];
      files.set(String(id), data);
      const asset = { id, name, label: "", state: "uploaded", size: data.length, url: `https://api.github.com${REPO}/releases/assets/${id}`, browser_download_url: `https://github.com/acme/demo/releases/download/v1.0.0/${name}`, digest: `sha256:${new Bun.CryptoHasher("sha256").update(data).digest("hex")}` };
      releases.find((r) => r.id === Number(upload[1]))?.assets.push(asset);
      return json(asset, 201);
    }
    const asset = /^GET \/repos\/acme\/demo\/releases\/assets\/(\d+)$/.exec(route);
    if (asset && files.has(asset[1]!)) {
      if ((req.headers.get("accept") ?? "").includes("octet-stream")) return new Response(null, { status: 302, headers: { location: `https://objects.githubusercontent.com/fixture/${asset[1]}` } });
      return json(releases.flatMap((r) => r.assets).find((a) => a.id === Number(asset[1])));
    }
    if (path.startsWith("/fixture/") && files.has(path.slice(9))) return new Response(new Uint8Array(files.get(path.slice(9))!), { headers: { "content-type": "application/octet-stream" } });
    if (route === `GET ${REPO}/actions/secrets/public-key`) return json({ key_id: "1", key: Buffer.alloc(32, 9).toString("base64") });
    if (route === `GET ${REPO}/actions/secrets`) return json({ total_count: 1, secrets: [{ name: "DEPLOY_KEY", created_at: NOW, updated_at: NOW }] });
    if (req.method === "PUT" && path.startsWith(`${REPO}/actions/secrets/`)) return new Response(null, { status: 201 });
    if (route === `GET ${REPO}/actions/variables`) return json({ total_count: 1, variables: [{ name: "REGION", value: "eu-west-1", created_at: NOW, updated_at: NOW }] });
    if (route === `GET ${REPO}/actions/workflows` || route === `GET ${REPO}/actions/workflows/1`) return json(path.endsWith("/1") ? { id: 1, name: "CI" } : { total_count: 1, workflows: [{ id: 1, node_id: "W_1", name: "CI", state: "active", path: ".github/workflows/ci.yml" }] });
    if (route === `GET ${REPO}/actions/runs`) return json({ total_count: 1, workflow_runs: [{ id: 11, workflow_id: 1, name: "CI", display_title: "First commit", status: "completed", conclusion: "success", head_branch: "main", head_sha: "0".repeat(40), event: "push", created_at: NOW, updated_at: LATER, run_started_at: NOW, html_url: "https://github.com/acme/demo/actions/runs/11", url: "https://api.github.com/x" }] });
    if (route === "GET /search/repositories") return json({ total_count: 1, incomplete_results: false, items: [{ id: 1, full_name: "acme/demo", name: "demo", owner: { login: "acme" }, description: "A made-up project", visibility: "private", private: true, updated_at: NOW }] });
    if (route === "POST /gists") return json({ id: "abc123", html_url: "https://gist.github.com/octocat/abc123", files: {} }, 201);
    if (route === "GET /gists") return json([]);
    if (req.method === "DELETE") return new Response(null, { status: 204 });
    return json(NOT_FOUND, 404);
  }

  return async (req: Request, url: URL, host: string): Promise<Response> => {
    const login = req.headers.get("authorization") ?? "";
    const basic = /^Basic (.+)$/i.exec(login);
    const token = basic ? Buffer.from(basic[1]!, "base64").toString().split(":").pop() : login.replace(/^(bearer|token) /i, "");
    if (host.endsWith("githubusercontent.com")) return rest(req, url.pathname, url);
    if (host === "github.com") {
      if (token !== FIXTURE_TOKENS.github) return plain("login needed\n", 401, { "www-authenticate": 'Basic realm="GitHub"' });
      const name = /^\/([\w-]+\/[\w-]+?)(\.git)?\//.exec(url.pathname)?.[1];
      if (!name || !existsSync(join(root, `${name}.git`))) return plain("Repository not found.\n", 404);
      return gitHttp(root, req, new URL(url.href.replace(url.pathname, url.pathname.replace(/^\/([\w-]+\/[\w-]+?)(\.git)?\//, "/$1.git/"))));
    }
    if (token !== FIXTURE_TOKENS.github) return json({ message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" }, 401);
    if (url.pathname === "/graphql") {
      const { query, variables } = (await req.json()) as { query: string; variables?: Record<string, unknown> };
      return json(fakeGraphql(query, variables ?? {}, graph), 200, { "x-oauth-scopes": "gist, read:org, repo, workflow" });
    }
    return rest(req, url.pathname, url);
  };
}

/* ---------- Doppler ---------- */

function doppler() {
  const project = { id: "shop", name: "shop", description: "The web shop", created_at: NOW };
  const environments = ["dev", "prd"].map((id) => ({ id, name: id === "dev" ? "Development" : "Production", project: "shop", created_at: NOW, initial_fetch_at: NOW }));
  const config = (name: string) => ({ name, root: true, locked: false, environment: name, project: "shop", created_at: NOW, initial_fetch_at: NOW, last_fetch_at: NOW, inheritable: false, inherits: [], inheritedBy: [] });
  const secrets: Record<string, Record<string, string>> = {
    dev: { DATABASE_URL: "postgres://dev.example.invalid/shop", STRIPE_KEY: "fixture-stripe-dev", DOPPLER_PROJECT: "shop", DOPPLER_CONFIG: "dev", DOPPLER_ENVIRONMENT: "dev" },
    prd: { DATABASE_URL: "postgres://prd.example.invalid/shop", STRIPE_KEY: "fixture-stripe-prd", DOPPLER_PROJECT: "shop", DOPPLER_CONFIG: "prd", DOPPLER_ENVIRONMENT: "prd" },
  };
  const fail = (message: string, status: number) => json({ messages: [message], success: false }, status);

  return async (req: Request, url: URL): Promise<Response> => {
    const login = req.headers.get("authorization") ?? "";
    const token = login.startsWith("Basic ") ? Buffer.from(login.slice(6), "base64").toString().split(":")[0] : login.replace(/^Bearer /i, "");
    if (token !== FIXTURE_TOKENS.doppler) return fail("Invalid Auth token", 401);
    const q = url.searchParams;
    const route = `${req.method} ${url.pathname.replace(/^\/v3/, "")}`;
    if (route === "GET /me") return json({ workplace: { name: "Acme", slug: "acme" }, type: "personal", token_preview: "dp.pt.…00001", slug: "fixture", created_at: NOW, name: "Fixture", last_seen_at: NOW });
    if (route === "GET /workplace") return json({ workplace: { id: "1", name: "Acme", billing_email: "billing@example.invalid" }, success: true });
    if (route === "GET /projects") return json({ projects: [project], page: 1, success: true });
    if (route === "POST /projects") {
      const b = (await req.json()) as { name: string; description?: string };
      return json({ project: { id: b.name, name: b.name, description: b.description ?? "", created_at: LATER }, success: true });
    }
    const wanted = q.get("project");
    if (wanted && wanted !== "shop") return fail("Could not find requested project", 404);
    if (route === "GET /projects/project") return json({ project, success: true });
    if (route === "GET /environments") return json({ environments, success: true });
    if (route === "GET /configs") return json({ configs: ["dev", "prd"].map(config), page: 1, success: true });
    const name = q.get("config") ?? "";
    const values = secrets[name];
    if (!values) return url.pathname.startsWith("/v3/configs/config") ? fail("Could not find requested config", 404) : fail("Not found", 404);
    if (route === "GET /configs/config") return json({ config: config(name), success: true });
    if (route === "GET /configs/config/secrets/names") return json({ names: Object.keys(values), success: true });
    if (route === "GET /configs/config/secrets/download") {
      const etag = `"${Bun.hash(JSON.stringify(values)).toString(36)}"`;
      if (q.get("format") === "env") return new Response(Object.entries(values).map(([k, v]) => `${k}="${v}"\n`).join(""), { headers: { etag } });
      return json(values, 200, { etag });
    }
    const all = () => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { raw: v, computed: v, note: "", rawVisibility: "masked", computedVisibility: "masked", rawValueType: { type: "string" }, computedValueType: { type: "string" } }]));
    if (route === "GET /configs/config/secrets") return json({ secrets: all(), success: true });
    if (route === "POST /configs/config/secrets" || route === "PUT /configs/config/secrets") {
      const b = (await req.json()) as { secrets?: Record<string, string>; change_requests?: { name: string; value?: string; shouldDelete?: boolean }[] };
      Object.assign(values, b.secrets);
      for (const c of b.change_requests ?? []) {
        if (c.shouldDelete) delete values[c.name];
        else values[c.name] = c.value ?? "";
      }
      return json({ secrets: all(), success: true });
    }
    return fail("Not found", 404);
  };
}

/* ---------- Depot ---------- */

/** One field of a protobuf message: text, a number, or a message inside it. */
function field(n: number, v: string | number | Uint8Array): Uint8Array {
  const varint = (x: number): number[] => (x < 128 ? [x] : [(x % 128) | 128, ...varint(Math.floor(x / 128))]);
  if (typeof v === "number") return Uint8Array.from([...varint(n << 3), ...varint(v)]);
  const b = typeof v === "string" ? Buffer.from(v) : v;
  return Buffer.concat([Uint8Array.from([...varint((n << 3) | 2), ...varint(b.length)]), b]);
}
const message = (...fields: Uint8Array[]) => new Uint8Array(Buffer.concat(fields));
/** The text in field `n` of a request, when it is one of the first 15 and shorter than 128 bytes. */
function textIn(b: Uint8Array, n: number): string {
  for (let i = 0; i + 1 < b.length; ) {
    const [tag, size] = [b[i]!, b[i + 1]!];
    if ((tag & 7) !== 2) return "";
    if (tag >> 3 === n) return Buffer.from(b.subarray(i + 2, i + 2 + size)).toString();
    i += 2 + size;
  }
  return "";
}

function depot() {
  const time = field(1, Date.parse(NOW) / 1000);
  const projects = [
    { id: "shop1234", name: "shop" },
    { id: "docs5678", name: "docs" },
  ];
  const project = (p: { id: string; name: string }) => message(field(1, p.id), field(2, "org_fixture"), field(3, p.name), field(4, "eu-central-1"), field(5, time), field(6, message(field(1, 50 * 1024 ** 3), field(2, 14))));

  return async (req: Request, url: URL): Promise<Response> => {
    const fail = (code: string, text: string, status: number) => json({ code, message: text }, status);
    if ((req.headers.get("authorization") ?? "") !== `Bearer ${FIXTURE_TOKENS.depot}`) return fail("unauthenticated", "Invalid token", 401);
    const type = req.headers.get("content-type") ?? "";
    const body = new Uint8Array(await req.arrayBuffer());
    const answer = (binary: Uint8Array, asJson: unknown) => (type.includes("json") ? json(asJson) : new Response(new Uint8Array(binary), { headers: { "content-type": "application/proto" } }));
    switch (url.pathname) {
      case "/depot.cli.v1beta1.ProjectsService/ListProjects":
        return answer(message(...projects.map((p) => field(1, message(field(1, p.id), field(2, p.name), field(3, "org_fixture"), field(4, "Acme"))))), { projects: projects.map((p) => ({ ...p, orgId: "org_fixture", orgName: "Acme" })) });
      case "/depot.cli.v1beta1.ProjectsService/ResetProjectCache":
        return answer(message(field(1, "shop"), field(2, "Acme")), {});
      case "/depot.core.v1.OrganizationService/ListOrganizations":
        return answer(message(field(1, message(field(1, "org_fixture"), field(2, "Acme")))), {});
      case "/depot.core.v1.ProjectService/GetProject": {
        const p = projects.find((x) => x.id === textIn(body, 1));
        return p ? answer(message(field(1, project(p))), {}) : fail("not_found", "Project not found", 404);
      }
      case "/depot.core.v1.ProjectService/CreateProject": {
        const made = { id: `new${projects.length}`, name: textIn(body, 1) };
        projects.push(made);
        return answer(message(field(1, project(made))), {});
      }
      case "/depot.cli.v1.BuildService/ListBuilds":
        return answer(message(field(1, message(field(1, "build1"), field(2, 2), field(4, time), field(5, field(1, Date.parse(LATER) / 1000))))), {});
      case "/depot.cli.v1.BuildService/GetPullToken":
        return answer(message(field(1, "fixture-pull-token"), field(2, "fixture.registry.depot.dev")), {});
      case "/depot.cli.v1.BuildService/CreateBuild":
        // A build needs a real builder, so the fake stops here.
        return fail("failed_precondition", "Builds do not run in fixture mode", 400);
      default:
        return fail("unimplemented", "Not in the fake Depot", 404);
    }
  };
}

/** `request`: as if it went to `https://<host>`. undefined = no fake for this host. */
export function createFixtureServices(dir: string) {
  const [gh, dop, dep] = [github(join(dir, "fixture-github")), doppler(), depot()];
  const seen: { method: string; host: string; path: string; token: boolean }[] = [];
  return {
    seen,
    async request(host: string, req: Request): Promise<Response | undefined> {
      const url = new URL(req.url);
      const real = Object.values(FIXTURE_TOKENS).some((t) => atobSafe(req.headers.get("authorization")).includes(t));
      seen.push({ method: req.method, host, path: url.pathname, token: real });
      if (/(^|\.)(github\.com|githubusercontent\.com)$/.test(host)) return gh(req, url, host);
      if (host === "api.doppler.com") return dop(req, url);
      if (host === "api.depot.dev") return dep(req, url);
      return undefined;
    },
  };
}

function atobSafe(header: string | null): string {
  const basic = /^Basic (.+)$/i.exec(header ?? "");
  return basic ? Buffer.from(basic[1]!, "base64").toString() : (header ?? "");
}

export type FixtureServices = ReturnType<typeof createFixtureServices>;
