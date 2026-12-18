// One table for the MCP tools, `mintkeep do` and the app. Nothing here reads or writes credentials, the vault or the
// agent rules. The app checks that an edit can't widen agent access.
import { COLOUR_IDS } from "./colours";
import { parseRoleInput } from "./vault";

export const ISSUES_URL = "https://github.com/rehanvdm/mintkeep/issues";
export const MAX_USER_REQUEST = 300;

/** The subset of JSON Schema that `checkArgs` checks. */
export type Schema =
  | { type: "object"; properties: Record<string, Schema>; required?: readonly string[]; additionalProperties: false; description?: string }
  | { type: "string" | readonly ["string", "null"]; maxLength: number; minLength?: number; pattern?: string; enum?: readonly (string | null)[]; description?: string }
  | { type: "integer"; enum: readonly number[]; description?: string }
  | { type: "boolean"; description?: string }
  | { type: "array"; items: Schema; maxItems: number; description?: string };

/**
 * What an edit can change about who may use a profile; the app refuses it when an agent could then use a profile
 * without asking. `profile`: an existing profile's credentials or name change. `new`: a profile is added, or one
 * gets this name or account (`from`: the account's profile when the edit doesn't say; `copies`: the new profile gets
 * `from`'s access, so a Deny `from` needs a Deny name).
 * `group`: a profile (with its account) moves to another group, or out of one (null). `group-delete`: its profiles lose
 * the group's rule. `sso-session`: the session's start URL or region change for every profile that uses it.
 */
export type Touch =
  | { kind: "profile"; name: string }
  | { kind: "new"; name: string; accountId?: string; from?: string; copies?: true }
  | { kind: "group"; profile: string; group: string | null }
  | { kind: "group-delete"; id: string }
  | { kind: "sso-session"; name: string };

export interface AgentAction {
  name: string;
  title: string;
  description: string;
  input: Extract<Schema, { type: "object" }>;
  /** Needs `user_request` and is logged in Activity. */
  edit: boolean;
  what?(args: Args): string;
  touches?(args: Args): Touch[];
}

// The values are checked against the schema before any of these run.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- checked against the action's schema before any use
export type Args = Record<string, any>;

const str = (maxLength: number, description: string, more: { minLength?: number; pattern?: string } = {}) => ({ type: "string" as const, maxLength, minLength: 1, ...more, description });
const opt = (maxLength: number, description: string) => ({ type: ["string", "null"] as const, maxLength, description });
const obj = (properties: Record<string, Schema>, required: readonly string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false as const });

const profile = str(128, "The profile's name, as list_profiles shows it.");
const region = str(32, "An AWS region, e.g. eu-west-1.");
const colour = { type: ["string", "null"] as const, maxLength: 16, enum: [...COLOUR_IDS, null], description: "A colour; null removes it." };
/** null removes a setting. Region alone keeps the live session. */
const settingChanges = obj({
  region: opt(32, "Default region."),
  sso_session: opt(64, "SSO profiles: the [sso-session] to sign in with."),
  sso_start_url: opt(512, "Older SSO profiles without a session: the start URL."),
  sso_region: opt(32, "Older SSO profiles: the IAM Identity Center region."),
  sso_account_id: opt(12, "SSO profiles: the 12-digit account ID."),
  sso_role_name: opt(64, "SSO profiles: the permission set (role) name."),
  role_arn: opt(2048, "Role profiles: the role to assume."),
  source_profile: opt(128, "Role profiles: the profile that assumes the role."),
  mfa_serial: opt(256, "The MFA device ARN."),
  duration_seconds: opt(6, "Role profiles: session length in seconds."),
  external_id: opt(1224, "Role profiles: the external ID."),
  role_session_name: opt(64, "Role profiles: the session name."),
});
function accountOf(arn: string): string | undefined {
  const role = parseRoleInput(arn);
  return "problem" in role ? undefined : role.accountId;
}
/** undefined = the settings don't say. */
const accountIn = (set: Args): string | undefined => set.sso_account_id ?? (set.role_arn ? accountOf(set.role_arn) : undefined);

export const AGENT_ACTIONS = [
  {
    name: "list_bookmarks",
    title: "List console bookmarks",
    description: "The user's AWS console bookmarks: id, name, URL and the profile a bookmark is pinned to (none = any profile).",
    input: obj({}),
    edit: false,
  },
  {
    name: "list_groups",
    title: "List profile groups",
    description: "The groups the user sorts profiles into, in their order: id, name, colour.",
    input: obj({}),
    edit: false,
  },
  {
    name: "list_sso_sessions",
    title: "List SSO sessions",
    description: "The [sso-session] blocks in the AWS config: name, start URL, region, sign-in state and how many profiles use each.",
    input: obj({}),
    edit: false,
  },
  {
    name: "list_sso_accounts",
    title: "List SSO accounts and roles",
    description: "The accounts and roles the user can reach through an SSO session (it must be signed in). Use it before create_sso_profiles.",
    input: obj({ session: str(64, "The SSO session's name.") }, ["session"]),
    edit: false,
  },
  {
    name: "profile_settings",
    title: "Show a profile's settings",
    description: "The profile's lines in the AWS config and credentials files, without secret values.",
    input: obj({ profile }, ["profile"]),
    edit: false,
  },
  {
    name: "save_bookmark",
    title: "Save a console bookmark",
    description: "Add a bookmark, or change one (give its id). The URL is any AWS console link; pin it to a profile, or leave profile out for any profile.",
    input: obj({ id: str(64, "Leave out to add a new bookmark."), name: str(120, "The bookmark's name."), url: str(2048, "An AWS console URL."), profile }, ["name", "url"]),
    edit: true,
    what: (a) => `${a.id ? "Changed" : "Added"} bookmark "${a.name}"`,
  },
  {
    name: "delete_bookmark",
    title: "Delete a console bookmark",
    description: "Delete a bookmark by its id (list_bookmarks shows them).",
    input: obj({ id: str(64, "The bookmark's id.") }, ["id"]),
    edit: true,
    what: (a) => `Deleted bookmark ${a.id}`,
  },
  {
    name: "save_group",
    title: "Add or rename a group",
    description: "Add a group (no id), or rename or recolour one.",
    input: obj({ id: str(64, "Leave out to add a new group."), name: str(60, "The group's name."), colour }, ["name"]),
    edit: true,
    what: (a) => `${a.id ? "Changed" : "Added"} group "${a.name}"`,
  },
  {
    name: "delete_group",
    title: "Delete a group",
    description: "Delete a group; its profiles become ungrouped. Refused when the group has an agent rule.",
    input: obj({ id: str(64, "The group's id.") }, ["id"]),
    edit: true,
    what: (a) => `Deleted group ${a.id}`,
    touches: (a) => [{ kind: "group-delete", id: a.id }],
  },
  {
    name: "move_group",
    title: "Move a group",
    description: "Move a group one place up (-1) or down (1) in the list.",
    input: obj({ id: str(64, "The group's id."), by: { type: "integer", enum: [-1, 1] } }, ["id", "by"]),
    edit: true,
    what: (a) => `Moved group ${a.id} ${a.by < 0 ? "up" : "down"}`,
  },
  {
    name: "save_profile_details",
    title: "Set a profile's group, note, account name or colour",
    description:
      "Change what the user sees for a profile. Only the fields you give change. The account name and group apply to every profile of the profile's account. group: an existing group's name, or null for no group; new_group adds a group and puts the profile in it.",
    input: obj(
      {
        profile,
        account_name: str(120, "The account's friendly name; \"\" clears it.", { minLength: 0 }),
        group: opt(60, "A group's name (list_groups), or null for no group."),
        new_group: str(60, "Add this group and put the profile in it."),
        note: str(500, "A note on the profile; \"\" clears it.", { minLength: 0 }),
        colour,
      },
      ["profile"],
    ),
    edit: true,
    what: (a) => `Changed details of ${a.profile}`,
    touches: (a) => (a.new_group !== undefined || a.group !== undefined ? [{ kind: "group", profile: a.profile, group: a.new_group !== undefined ? null : a.group }] : []),
  },
  {
    name: "set_account_name",
    title: "Name an AWS account",
    description: "The friendly name shown for an account ID; \"\" stops asking for one.",
    input: obj({ account_id: str(12, "The 12-digit account ID.", { pattern: "^\\d{12}$" }), name: str(120, "The name.", { minLength: 0 }) }, ["account_id", "name"]),
    edit: true,
    what: (a) => `Named account ${a.account_id} "${a.name}"`,
  },
  {
    name: "update_profile",
    title: "Edit a profile",
    description:
      "Change a profile's settings in the AWS config and/or rename it (its bookmarks, rules and source_profile references follow). set holds only the keys to change; null removes one. Anything but region stops its live session. Refused on a profile agents may use without asking.",
    input: obj({ profile, name: str(128, "A new name; leave out to keep it."), set: settingChanges }, ["profile", "set"]),
    edit: true,
    what: (a) => `Edited ${a.profile}${a.name && a.name !== a.profile ? `, renamed to ${a.name}` : ""}`,
    // Its new name or account can have another rule.
    touches: (a) =>
      (a.name && a.name !== a.profile) || Object.keys(a.set).some((k) => k !== "region")
        ? [{ kind: "profile", name: a.profile }, { kind: "new", name: a.name ?? a.profile, accountId: accountIn(a.set), from: a.profile }]
        : [],
  },
  {
    name: "duplicate_profile",
    title: "Duplicate a profile",
    description: "A new profile from an existing one's config, with some settings changed (null removes one). Keys in the vault are copied; plain-text keys aren't.",
    input: obj({ from: profile, name: str(128, "The new profile's name."), set: settingChanges }, ["from", "name", "set"]),
    edit: true,
    what: (a) => `Duplicated ${a.from} as ${a.name}`,
    touches: (a) => [{ kind: "new", name: a.name, accountId: accountIn(a.set), from: a.from, copies: true }],
  },
  {
    name: "create_role_profile",
    title: "Add a role profile",
    description: "Add a profile that assumes a role (role_arn) with another profile's credentials (source_profile).",
    input: obj({ name: str(128, "The new profile's name."), role_arn: str(2048, "The role ARN."), source_profile: profile, region }, ["name", "role_arn", "source_profile", "region"]),
    edit: true,
    what: (a) => `Added role profile ${a.name}`,
    touches: (a) => [{ kind: "new", name: a.name, accountId: accountOf(a.role_arn), from: a.source_profile, copies: true }],
  },
  {
    name: "delete_profile",
    title: "Delete a profile",
    description:
      "Remove a profile from the AWS config and credentials files, and its keys from the vault. This can't be undone: confirm the exact profile with the user first.",
    input: obj({ profile }, ["profile"]),
    edit: true,
    what: (a) => `Deleted profile ${a.profile}`,
  },
  {
    name: "save_sso_session",
    title: "Add or change an SSO session",
    description: "Add an [sso-session] block (create: true) or change an existing one's start URL and region (create: false).",
    input: obj(
      { name: str(64, "The session's name."), start_url: str(512, "The AWS access portal URL, e.g. https://my-org.awsapps.com/start."), region, create: { type: "boolean", description: "true adds a new session, false changes an existing one." } },
      ["name", "start_url", "region", "create"],
    ),
    edit: true,
    what: (a) => `${a.create ? "Added" : "Changed"} SSO session ${a.name}`,
    touches: (a) => (a.create ? [] : [{ kind: "sso-session", name: a.name }]),
  },
  {
    name: "create_sso_profiles",
    title: "Add SSO profiles",
    description: "Add one profile per account and role of an SSO session (list_sso_accounts shows them), in one write.",
    input: obj(
      {
        session: str(64, "The SSO session's name."),
        region,
        profiles: { type: "array", maxItems: 200, items: obj({ name: str(128, "The new profile's name."), account_id: str(12, "The 12-digit account ID.", { pattern: "^\\d{12}$" }), role_name: str(64, "The role (permission set) name.") }, ["name", "account_id", "role_name"]) },
      },
      ["session", "region", "profiles"],
    ),
    edit: true,
    what: (a) => `Added ${a.profiles.length} SSO profile${a.profiles.length === 1 ? "" : "s"} for ${a.session}`,
    touches: (a) => a.profiles.map((p: Args) => ({ kind: "new" as const, name: p.name, accountId: p.account_id })),
  },
  {
    name: "stop_session",
    title: "Sign a profile out",
    description: "Forget the profile's temporary credentials in MintKeep and the AWS CLI's cache (AWS doesn't revoke them).",
    input: obj({ profile }, ["profile"]),
    edit: true,
    what: (a) => `Stopped the session of ${a.profile}`,
  },
] as const satisfies readonly AgentAction[];

export type AgentActionName = (typeof AGENT_ACTIONS)[number]["name"];

export const agentAction = (name: unknown): AgentAction | undefined => AGENT_ACTIONS.find((a) => a.name === name);

export const USER_REQUEST = {
  type: "string",
  minLength: 1,
  maxLength: MAX_USER_REQUEST,
  description:
    "Required. The user's own words in this chat that ask for this change, quoted. Make a change only when the user asked for it; when it isn't clear, ask them first.",
} as const;

/** Edits also take `user_request`. */
export function actionSchema(a: AgentAction): AgentAction["input"] {
  return a.edit ? { ...a.input, properties: { ...a.input.properties, user_request: USER_REQUEST }, required: [...(a.input.required ?? []), "user_request"] } : a.input;
}

export const NO_ACTION = `MintKeep has no tool for that. Ask the user to do it in the MintKeep window. If they want agents to do it, suggest they open an issue at ${ISSUES_URL}.`;

/** The first problem found, or undefined. */
export function checkArgs(schema: Schema, v: unknown, at = "arguments"): string | undefined {
  if (schema.type === "object") {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return `${at} must be an object.`;
    const o = v as Record<string, unknown>;
    const extra = Object.keys(o).find((k) => !Object.hasOwn(schema.properties, k));
    if (extra) return `Unknown argument "${extra}" in ${at}.`;
    for (const k of schema.required ?? []) if (o[k] === undefined) return `${at === "arguments" ? "" : `${at}.`}${k} is required.`;
    for (const [k, s] of Object.entries(schema.properties)) {
      if (o[k] === undefined) continue;
      const p = checkArgs(s, o[k], at === "arguments" ? k : `${at}.${k}`);
      if (p) return p;
    }
    return undefined;
  }
  if (schema.type === "array") {
    if (!Array.isArray(v)) return `${at} must be a list.`;
    if (v.length > schema.maxItems) return `${at} takes at most ${schema.maxItems} items.`;
    for (let i = 0; i < v.length; i++) {
      const p = checkArgs(schema.items, v[i], `${at}[${i}]`);
      if (p) return p;
    }
    return undefined;
  }
  if (schema.type === "boolean") return typeof v === "boolean" ? undefined : `${at} must be true or false.`;
  if (schema.type === "integer") return schema.enum.includes(v as number) ? undefined : `${at} must be one of ${schema.enum.join(", ")}.`;
  if (v === null && Array.isArray(schema.type)) return undefined;
  if (typeof v !== "string") return `${at} must be text${Array.isArray(schema.type) ? " or null" : ""}.`;
  if (v.length > schema.maxLength) return `${at} is too long (at most ${schema.maxLength} characters).`;
  if (v.length < (schema.minLength ?? 0)) return `${at} can't be empty.`;
  if (schema.enum && !schema.enum.includes(v)) return `${at} must be one of ${schema.enum.filter((x) => x !== null).join(", ")}.`;
  if (schema.pattern && !new RegExp(schema.pattern).test(v)) return `${at} isn't valid.`;
  return undefined;
}
