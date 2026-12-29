import { describe, expect, test } from "bun:test";
import { graphqlMutation, hostAllowed, passedEnv, SERVICE_SPECS, TOOL_SPECS, type ToolRequest } from "./catalog";

const req = (line: string, body?: string, host = "x.test"): ToolRequest => {
  const [method, url] = line.split(" ") as [string, string];
  const u = new URL(url, "https://x.test");
  return { method, host, path: u.pathname, query: u.searchParams, ...(body === undefined ? {} : { body }) };
};
const q = (query: string) => JSON.stringify({ query });

describe("graphqlMutation", () => {
  test.each([
    ["query Q($a: Int) { viewer { login } }", undefined],
    ["{ viewer { login } }", undefined],
    ["fragment F on User { login } query Q { viewer { ...F } }", undefined],
    ['query Q { search(query: "mutation X") { id } }', undefined],
    ["mutation PullRequestCreate($i: I!) { createPullRequest(input: $i) { id } }", "PullRequestCreate"],
    ["mutation { a }", ""],
    ["# query\nmutation M { a }", "M"],
    ["query Q { a } mutation M { b }", "M"],
    ["subscription S { a }", "S"],
    ["something { a }", ""],
  ])("%p", (query, name) => expect(graphqlMutation(q(query))).toBe(name));

  test("a fragment with a clever name does not hide a mutation", () => {
    expect(graphqlMutation(q("fragment mutation on User { id } mutation M { b }"))).toBeString();
  });

  test("a body that can't be read counts as a change", () => {
    for (const b of [undefined, "", "[]", "{", JSON.stringify([{ query: "query { a }" }])]) expect(graphqlMutation(b)).toBe("");
  });
});

describe("what a request does", () => {
  const { github, doppler, depot } = SERVICE_SPECS;
  test("GitHub", () => {
    expect(github.asks(req("GET /repos/a/b"))).toBeUndefined();
    expect(github.asks(req("DELETE /repos/a/b"))).toEqual({ kind: "change", what: "DELETE /repos/a/b" });
    expect(github.asks(req("POST /graphql", q("mutation M { a }")))).toEqual({ kind: "change", what: "GraphQL M" });
    expect(github.asks(req("POST /graphql"))).toMatchObject({ kind: "change" });
    expect(github.asks(req("POST /a/b.git/git-upload-pack", undefined, "github.com"))).toBeUndefined();
    expect(github.asks(req("POST /repos/a/b/git-upload-pack", undefined, "api.github.com"))).toMatchObject({ kind: "change" });
    expect(github.asks(req("POST /a/b.git/git-receive-pack"))).toEqual({ kind: "change", what: "Push to a/b" });
  });
  test("Doppler: a secret asks too, its name does not", () => {
    expect(doppler.asks(req("GET /v3/configs/config/secrets?project=p&config=dev"))).toEqual({ kind: "secret", what: "The secrets of p/dev" });
    expect(doppler.asks(req("GET /v3/configs/config/secret?name=A"))).toMatchObject({ kind: "secret" });
    expect(doppler.asks(req("GET /v3/configs/config/logs/log"))).toMatchObject({ kind: "secret" });
    // The same place under another name, e.g. with --api-host https://api.doppler.com/
    for (const p of ["//v3/configs/config/secrets", "/v3/configs/config/%73ecrets", "/V3/configs/config/secrets", "/v3/configs/config/secrets/", "/v3/something/new"])
      expect(doppler.asks({ ...req("GET /"), path: p })).toMatchObject({ kind: "secret" });
    expect(doppler.asks(req("GET /v3/configs/config/secrets/names"))).toBeUndefined();
    expect(doppler.asks(req("GET /v3/projects"))).toBeUndefined();
    expect(doppler.asks(req("POST /v3/configs/config/secrets"))).toMatchObject({ kind: "change" });
  });
  test("Depot: unknown calls are a change", () => {
    expect(depot.asks(req("POST /depot.cli.v1beta1.ProjectsService/ListProjects"))).toBeUndefined();
    expect(depot.asks(req("POST /depot.cli.v1.BuildService/GetPullToken"))).toEqual({ kind: "secret", what: "GetPullToken" });
    expect(depot.asks(req("POST /depot.cli.v1.BuildService/CreateBuild"))).toEqual({ kind: "change", what: "CreateBuild" });
    for (const p of ["/depot.cli.v1.BuildService/Frobnicate", "/depot.cli.v1.BuildService/DeleteProject/List", "/ListProjects"]) expect(depot.asks(req(`POST ${p}`))).toMatchObject({ kind: "change" });
  });
});

describe("hosts", () => {
  test("a name that only looks like one of the service is not allowed", () => {
    const { github, depot } = SERVICE_SPECS;
    expect(hostAllowed(github, "objects.githubusercontent.com", 443)).toBe(true);
    for (const h of ["evilgithubusercontent.com", "github.com.evil.test", "githubusercontent.com.evil.test"]) expect(hostAllowed(github, h, 443)).toBe(false);
    expect(hostAllowed(github, "objects.githubusercontent.com", 22)).toBe(false);
    expect(hostAllowed(depot, "203.0.113.4", 443)).toBe(true);
    expect(hostAllowed(depot, "203.0.113.4", 8080)).toBe(false);
  });
});

describe("passedEnv", () => {
  test("settings go in, tokens and code loaders stay out", () => {
    const env = { TERM: "xterm", GH_REPO: "a/b", GH_TOKEN: "real", GITHUB_TOKEN: "real", NODE_OPTIONS: "--require x", LD_PRELOAD: "x", AWS_SECRET_ACCESS_KEY: "real", GH_ACCESSIBLE_COLORS: "1" };
    expect(passedEnv(TOOL_SPECS.gh, env, [])).toEqual({ TERM: "xterm", GH_REPO: "a/b", GH_ACCESSIBLE_COLORS: "1" });
  });
  test("depot also gets the ones that its arguments name", () => {
    const env = { NPM_TOKEN: "x", OTHER: "y", DEPOT_TOKEN: "real", LD_PRELOAD: "x", PATH: "/x" };
    expect(passedEnv(TOOL_SPECS.depot, env, ["build", "--build-arg", "NPM_TOKEN", "--secret=id=t,env=DEPOT_TOKEN", "--build-arg=LD_PRELOAD", "--build-arg=PATH"])).toEqual({ NPM_TOKEN: "x" });
  });
});

describe("commands that need no login, or can't work", () => {
  test("offline", () => {
    const { gh, doppler } = TOOL_SPECS;
    for (const a of [[], ["--version"], ["help"], ["pr", "--help"]]) expect(gh.offline(a)).toBe(true);
    expect(gh.offline(["pr", "list"])).toBe(false);
    expect(doppler.offline(["run", "--", "psql", "-h", "db", "--version"])).toBe(false);
    expect(gh.offline(["auth", "login", "-h", "github.com"])).toBe(false);
  });
  test("login commands belong to MintKeep", () => {
    const { gh, doppler, depot } = TOOL_SPECS;
    for (const a of [["auth", "login"], ["auth", "--hostname=x", "logout"], ["auth", "setup-git"]]) expect(gh.changesLogin(a)).toBe(true);
    expect(gh.changesLogin(["auth", "status"])).toBe(false);
    expect(doppler.changesLogin(["login"]) && depot.changesLogin(["logout"])).toBe(true);
  });
  test("doppler run --mount, but not the --mount of the program that it runs", () => {
    const { cannot } = TOOL_SPECS.doppler;
    expect(cannot!(["run", "--mount", "x.json", "--", "a"])).toContain("can't mount");
    expect(cannot!(["run", "--", "docker", "run", "--mount", "x"])).toBeUndefined();
  });
});
