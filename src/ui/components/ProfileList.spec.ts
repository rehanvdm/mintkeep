import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import configText from "../../../tests/fixtures/aws-config?raw";
import credentialsText from "../../../tests/fixtures/aws-credentials?raw";
import { parseProfiles } from "../../core/awsConfig/profiles";
import { planMoveSsoSession } from "../../core/sso/vaultMove";
import metaText from "../../../tests/fixtures/meta.json?raw";
import { parseMeta } from "../../core/meta";
import { profileGroup, type Organisation } from "../../shared/profileListing";
import type { ActiveSession, Bookmark } from "../../shared/types";
import type { RowClick } from "../../shared/settings";
import type { AgentGrantEntry } from "../../shared/agents";
import ProfileList from "./ProfileList.vue";

const plainConfig = parseProfiles(configText, credentialsText);
/** The acme SSO session is in the vault, so its rows have their buttons. legacy-sso stays plain. */
const { profiles } = parseProfiles(planMoveSsoSession(configText, plainConfig, "acme", "mintkeep").text, credentialsText);
const fixtureOrg = parseMeta(metaText);
const { bookmarks } = fixtureOrg;
const plain: Organisation = { groups: [], accounts: {}, profileMeta: {} };
const org: Organisation = { groups: fixtureOrg.groups, accounts: fixtureOrg.accounts, profileMeta: fixtureOrg.profiles };
const inAnHour = new Date(Date.now() + 3600_000).toISOString();

function mountList(
  o: { opening?: string[]; org?: Organisation; sessions?: ActiveSession[]; firefox?: boolean; bookmarks?: Bookmark[]; rowClick?: RowClick; grants?: AgentGrantEntry[] } = {},
) {
  return mount(ProfileList, {
    props: {
      profiles,
      org: o.org ?? plain,
      bookmarks: o.bookmarks ?? bookmarks,
      sessions: o.sessions ?? [],
      ssoSessions: [],
      legacySso: [],
      opening: new Set(o.opening ?? []),
      starting: new Set<string>(),
      firefox: o.firefox,
      rowClick: o.rowClick,
      grants: o.grants,
    },
  });
}
const rowSel = (name: string) => `[data-testid="profile-row"][data-profile="${name}"]`;

describe("ProfileList", () => {
  it("shows agent grants under the row by default; the badge hides them until a new grant comes", async () => {
    const grant = (caller: string): AgentGrantEntry => ({ profile: "prod-admin", caller, grant: "hour", at: new Date().toISOString(), until: inAnHour });
    const w = mountList({ grants: [grant("Claude Code")] });
    const prod = () => w.find(rowSel("prod-admin"));
    expect(prod().findAll('[data-testid="agent-grant"]')).toHaveLength(1);
    expect(w.find(rowSel("staging-dev")).find('[data-testid="agent-grants-badge"]').exists()).toBe(false);

    await prod().find('[data-testid="agent-grants-badge"]').trigger("click");
    expect(prod().find('[data-testid="agent-grants"]').exists()).toBe(false);
    expect(prod().find('[data-testid="agent-grants-badge"]').exists()).toBe(true);

    await w.setProps({ grants: [grant("Claude Code"), grant("Codex")] });
    expect(prod().findAll('[data-testid="agent-grant"]')).toHaveLength(2);
  });

  it("never shows account numbers: unnamed accounts are plain rows that ask for a name", () => {
    const w = mountList();
    expect(w.findAll('[data-testid="group-name"]').map((g) => g.text())).toEqual(["Ungrouped"]);
    expect(w.findAll('[data-testid="account-header"]')).toHaveLength(0);
    expect(w.findAll('[data-testid="account"]').map((a) => a.attributes("data-account"))).toEqual([
      "222222222222", // ci-deployer
      "", // default
      "777777777777", // dev-admin
      "444444444444", // gov-audit
      "333333333333", // legacy-sso
      "", // old-keys
      "555555555555", // personal
      "111111111111", // prod-admin
      "", // tooling
    ]);
    const titles = w.findAll('[data-testid="row-title"], [data-testid="row-profile"]').map((t) => t.text());
    expect(titles.filter((t) => /\d{4}-\d{4}-\d{4}|\d{12}/.test(t))).toEqual([]);
    const legacy = w.find(rowSel("legacy-sso"));
    expect(legacy.find('[data-testid="row-title"]').text()).toBe("legacy-sso");
    expect(legacy.find('[data-testid="row-profile"]').exists()).toBe(false);
    expect(legacy.find('[data-testid="profile-details"]').text()).toBe("3333-3333-3333 · SSO · Developer · us-west-2");
    expect(legacy.find('[data-testid="name-account"]').exists()).toBe(true);
    expect(w.find(rowSel("prod-admin")).find('[data-testid="name-account"]').exists()).toBe(true);
    expect(w.find(rowSel("prod-readonly")).find('[data-testid="name-account"]').exists()).toBe(false);
    expect(w.find(rowSel("prod-admin")).find('[data-testid="profile-details"]').text()).toBe("1111-1111-1111 · SSO · AdministratorAccess · eu-west-1");
    expect(w.find(rowSel("tooling")).find('[data-testid="name-account"]').exists()).toBe(false);
    expect(w.find(rowSel("tooling")).find('[data-testid="profile-details"]').text()).toBe("Process · eu-west-1");
  });

  it("a cleared account name stops asking; the export name stands in for the profile's", () => {
    const w = mountList({
      org: { ...plain, accounts: { "333333333333": { name: "" }, "555555555555": { name: "Personal" } }, profileMeta: { "legacy-sso": { exportAs: "legacy" }, personal: { exportAs: "me" } } },
    });
    const legacy = w.find(rowSel("legacy-sso"));
    expect(legacy.find('[data-testid="name-account"]').exists()).toBe(false);
    expect(legacy.find('[data-testid="row-title"]').text()).toBe("legacy");
    expect(legacy.find('[data-testid="profile-details"]').text()).toMatch(/^profile legacy-sso · 3333-3333-3333 · SSO/);
    const personal = w.find(rowSel("personal"));
    expect(personal.find('[data-testid="row-title"]').text()).toBe("Personal");
    expect(personal.find('[data-testid="row-profile"]').text()).toBe("me");
  });

  it("groups, account names instead of numbers, notes", () => {
    const w = mountList({ org });
    expect(w.findAll('[data-testid="group-name"]').map((g) => g.text())).toEqual(["Acme", "Personal", "Ungrouped"]);
    const personal = w.findAll('[data-testid="group"]')[1]!;
    expect(personal.findAll('[data-testid="profile-row"]').map((r) => r.attributes("data-profile"))).toEqual(["dev-admin", "dev-user", "personal", "tooling"]);
    expect(personal.find('[data-testid="account-title"]').text()).toBe("Dev sandbox");
    const personalRow = w.find(rowSel("personal"));
    expect(personalRow.find('[data-testid="row-title"]').text()).toBe("Personal");
    expect(personalRow.find('[data-testid="profile-details"]').text()).toMatch(/^5555-5555-5555 · /);
    expect(w.find(rowSel("prod-admin")).find('[data-testid="row-note"]').text()).toContain("Break-glass only");
  });

  it("a folded group hides its accounts", () => {
    const folded = { ...org, groups: org.groups.map((g) => (g.id === "fixture-acme" ? { ...g, collapsed: true } : g)) };
    const w = mountList({ org: folded });
    expect(w.find(rowSel("prod-admin")).exists()).toBe(false);
    expect(w.find('[data-group="fixture-acme"]').attributes("data-folded")).toBeDefined();
  });

  it("a folded Ungrouped keeps its header to unfold with once the last group is gone", () => {
    const w = mountList({ org: { ...org, groups: [], ungroupedCollapsed: true } });
    expect(w.find(rowSel("prod-admin")).exists()).toBe(false);
    expect(w.find('[data-group=""] [data-testid="group-toggle"]').exists()).toBe(true);
  });

  it("Ungrouped folds like a group", async () => {
    const w = mountList({ org: { ...org, ungroupedCollapsed: true } });
    const ungrouped = w.find('[data-group=""]');
    expect(ungrouped.attributes("data-folded")).toBeDefined();
    expect(ungrouped.findAll('[data-testid="profile-row"]')).toHaveLength(0);
    expect(ungrouped.find('[data-testid="group-count"]').exists()).toBe(true);
    await ungrouped.find('[data-testid="group-toggle"]').trigger("click");
    expect(w.emitted("group")?.[0]?.[0]).toBe("toggle");
  });

  it("with bookmarks, the console button opens a menu: the console first, then the bookmarks", async () => {
    const w = mountList({ firefox: true });
    await w.find(rowSel("prod-readonly")).find('[data-testid="open-firefox"]').trigger("click");
    expect(w.emitted("open")).toEqual([["prod-readonly", undefined, undefined]]);
    await w.find(rowSel("prod-admin")).find('[data-testid="open-firefox"]').trigger("click");
    expect(w.emitted("open")).toHaveLength(1);
    const items = [...document.querySelectorAll<HTMLElement>('[data-testid="console-menu-content"] [role="menuitem"]')];
    expect(items.map((i) => i.textContent?.trim())).toEqual(["AWS console", "Orders API", "Orders logs", "Add bookmark", "Manage bookmarks"]);
    items[0]!.click();
    items[1]!.click();
    expect(w.emitted("open")!.slice(1)).toEqual([["prod-admin", undefined, undefined], ["prod-admin", bookmarks[2]!.url, "Orders API"]]);
    items[3]!.click();
    items[4]!.click();
    expect(w.emitted("action")).toEqual([["bookmark", "prod-admin"], ["bookmarks", "prod-admin"]]);
    w.unmount();
  });

  it("details and actions are in a hover layer; a note stays visible", () => {
    const w = mountList({ org });
    const row = w.find(rowSel("prod-admin"));
    expect(row.find('[data-testid="profile-details"]').classes()).toContain("opacity-0");
    expect(row.find('[data-testid="console-buttons"]').classes()).toContain("opacity-0");
    expect(row.find('[data-testid="profile-menu"]').element.parentElement!.classList).toContain("opacity-0");
    expect(row.find('[data-testid="session-start"]').element.closest(".opacity-0")).toBeNull();
    expect(row.find('[data-testid="row-note"]').text()).toContain("Break-glass only");
    const busy = mountList({ opening: ["prod-admin"] }).find(rowSel("prod-admin"));
    expect(busy.find('[data-testid="console-buttons"]').classes()).toContain("opacity-100");
  });

  it("session: timer and stop when active, start otherwise; Console alone also works", async () => {
    const w = mountList({ sessions: [{ profile: "staging-dev", expiresAt: inAnHour }] });
    const active = w.find(rowSel("staging-dev"));
    expect(active.find('[data-testid="session-timer"]').text()).toMatch(/^(59m|1h)$/);
    await active.find('[data-testid="session-stop"]').trigger("click");
    const idle = w.find(rowSel("dev-user"));
    expect(idle.find('[data-testid="session-timer"]').exists()).toBe(false);
    await idle.find('[data-testid="session-start"]').trigger("click");
    await w.find(rowSel("prod-readonly")).find('[data-testid="open-console"]').trigger("click");
    expect(w.emitted("action")).toEqual([
      ["stop", "staging-dev"],
      ["start", "dev-user"],
    ]);
    expect(w.emitted("open")).toEqual([["prod-readonly", undefined, undefined]]);
  });

  it("disables unsupported and in-flight rows", () => {
    const w = mountList({ opening: ["prod-admin"] });
    expect(w.find(`${rowSel("prod-admin")} [data-testid="open-console"]`).attributes()).toHaveProperty("disabled");
    expect(w.find(`${rowSel("prod-admin")} [data-testid="session-busy"]`).exists()).toBe(true);
    expect(w.find(`${rowSel("default")} [data-testid="console-group"]`).attributes("title")).toContain("no credentials");
  });

  it("plain-text keys get Move to vault instead of a console button", async () => {
    const w = mountList();
    expect(w.find(`${rowSel("personal")} [data-testid="open-console"]`).exists()).toBe(false);
    await w.find(`${rowSel("personal")} [data-testid="move-to-vault"]`).trigger("click");
    expect(w.emitted("action")).toEqual([["import", "personal"]]);
    expect(w.find(`${rowSel("dev-user")} [data-testid="move-to-vault"]`).exists()).toBe(false);
  });

  it("a plain SSO row gets Move to vault instead of ▶, terminal and console, and no row click; a live session keeps ■", async () => {
    const w = mountList({ rowClick: "console", sessions: [{ profile: "legacy-sso", expiresAt: inAnHour }] });
    const row = w.find(rowSel("legacy-sso"));
    for (const id of ["session-start", "open-cli", "open-console"]) expect(row.find(`[data-testid="${id}"]`).exists()).toBe(false);
    expect(row.find('[data-testid="session-stop"]').exists()).toBe(true);
    await row.find('[data-testid="row-title"]').trigger("click");
    expect(w.emitted("open")).toBeUndefined();
    await row.find('[data-testid="move-sso-to-vault"]').trigger("click");
    expect(w.emitted("action")).toEqual([["move-sso", "legacy-sso"]]);
    const moved = w.find(rowSel("prod-readonly"));
    for (const id of ["session-start", "open-cli", "open-console"]) expect(moved.find(`[data-testid="${id}"]`).exists()).toBe(true);
    expect(moved.find('[data-testid="move-sso-to-vault"]').exists()).toBe(false);
  });

  it("a row to import from another tool opens nothing on click, though its profile could", async () => {
    const imported = profiles.map((p) => (p.name === "prod-admin" ? { ...p, importFrom: "aws-vault" as const } : p));
    const w = mountList({ rowClick: "console" });
    await w.setProps({ profiles: imported });
    const row = w.find(rowSel("prod-admin"));
    await row.find('[data-testid="row-title"]').trigger("click");
    expect(w.emitted("open")).toBeUndefined();
    await row.find('[data-testid="import-tool-row"]').trigger("click");
    expect(w.emitted("action")).toEqual([["import-tool", "prod-admin"]]);
  });

  it("an expired session doesn't count as active", () => {
    const w = mountList({ org, sessions: [{ profile: "prod-admin", expiresAt: new Date(Date.now() - 1000).toISOString() }] });
    expect(w.find('[data-testid="group-active"]').exists()).toBe(false);
    expect(w.find(`${rowSel("prod-admin")} [data-testid="session-timer"]`).exists()).toBe(false);
  });

  it("profiles that can't sign in: CLI and console buttons disabled, no session control", () => {
    const w = mountList({ firefox: true });
    expect(w.find(`${rowSel("prod-admin")} [data-testid="open-firefox"]`).attributes()).not.toHaveProperty("disabled");
    for (const id of ["open-cli", "open-firefox"]) expect(w.find(`${rowSel("default")} [data-testid="${id}"]`).attributes()).toHaveProperty("disabled");
    expect(w.find(`${rowSel("default")} [data-testid="session-start"]`).exists()).toBe(false);
    expect(w.find(`${rowSel("personal")} [data-testid="open-cli"]`).exists()).toBe(false);
  });

  it("CLI button: opens a terminal; the second button is Firefox when it's there, else the default browser", async () => {
    const w = mountList({ firefox: true });
    const row = w.find(rowSel("prod-admin"));
    const buttons = row.find('[data-testid="console-buttons"]').findAll("button").map((b) => b.attributes("data-testid"));
    expect(buttons).toEqual(["open-cli", "open-firefox"]);
    await row.find('[data-testid="open-cli"]').trigger("click");
    expect(w.emitted("action")).toEqual([["terminal", "prod-admin"]]);
    const noFirefox = mountList().find(rowSel("prod-admin"));
    expect(noFirefox.find('[data-testid="console-buttons"]').findAll("button").map((b) => b.attributes("data-testid"))).toEqual(["open-cli", "open-console"]);
  });

  it("one console button: Firefox when it's there, else the default browser; no browser picking", async () => {
    expect(mountList().find('[data-testid="open-firefox"]').exists()).toBe(false);
    const w = mountList({ firefox: true });
    const row = w.find(rowSel("prod-readonly"));
    expect(row.find('[data-testid="open-console"]').exists()).toBe(false);
    await row.find('[data-testid="open-firefox"]').trigger("click", { altKey: true });
    expect(w.emitted("open")).toEqual([["prod-readonly", undefined, undefined]]);
  });

  it("a row click does the chosen action: nothing by default, never on buttons or rows without a console", async () => {
    const title = (w: ReturnType<typeof mountList>, name: string) => w.find(rowSel(name)).find('[data-testid="row-title"]');
    let w = mountList();
    await title(w, "prod-admin").trigger("click");
    expect(w.emitted("open")).toBeUndefined();
    expect(w.emitted("action")).toBeUndefined();

    w = mountList({ rowClick: "console" });
    await title(w, "prod-admin").trigger("click");
    expect(w.emitted("open")).toEqual([["prod-admin", undefined, undefined]]);
    await w.find(rowSel("prod-admin")).find('[data-testid="open-cli"]').trigger("click");
    expect(w.emitted("open")).toHaveLength(1);
    await title(w, "personal").trigger("click");
    expect(w.emitted("open")).toHaveLength(1);

    w = mountList({ rowClick: "terminal", opening: ["staging-dev"] });
    await title(w, "prod-admin").trigger("click");
    await title(w, "staging-dev").trigger("click");
    expect(w.emitted("action")).toEqual([["terminal", "prod-admin"]]);

  });

  it("drag a row onto a group moves that profile alone; an Ungrouped area shows while dragging when there is none", async () => {
    // Every profile in a group, so the list has no Ungrouped section.
    const grouped = { ...org, profileMeta: { ...org.profileMeta } };
    for (const p of profiles) if (!profileGroup(org, p)) grouped.profileMeta[p.name] = { ...grouped.profileMeta[p.name], group: "fixture-personal" };
    const w = mountList({ org: grouped });
    const dataTransfer = { setData: () => {}, effectAllowed: "" };
    const row = w.find(rowSel("prod-readonly"));
    expect(row.attributes("draggable")).toBe("true");
    expect(w.find('[data-testid="ungroup-drop"]').exists()).toBe(false);
    await row.trigger("dragstart", { dataTransfer });
    expect(w.find(rowSel("prod-readonly")).attributes("data-dragging")).toBeDefined();
    const personal = w.find('[data-group="fixture-personal"]');
    await personal.trigger("dragover", { dataTransfer });
    expect(personal.classes()).toContain("ring-2");
    await personal.trigger("drop", { dataTransfer });
    expect(w.emitted("move")).toEqual([["prod-readonly", "fixture-personal"]]);

    await row.trigger("dragstart", { dataTransfer });
    await w.find('[data-group="fixture-acme"]').trigger("drop", { dataTransfer });
    await row.trigger("dragstart", { dataTransfer });
    await w.find('[data-testid="ungroup-drop"]').trigger("drop", { dataTransfer });
    expect(w.emitted("move")).toEqual([["prod-readonly", "fixture-personal"], ["prod-readonly", null]]);
    expect(w.find('[data-testid="ungroup-drop"]').exists()).toBe(false);
  });

  it("without groups rows aren't draggable", () => {
    expect(mountList().find(rowSel("prod-admin")).attributes("draggable")).toBeUndefined();
  });
});
