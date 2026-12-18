// The args come over the socket from any process of this user, so the schema is checked here, whatever the client
// checked.
import { actionSchema, agentAction, checkArgs, NO_ACTION, type AgentActionName, type Args } from "../../shared/agentActions";
import type { ApiRequestHandlers } from "../../shared/api";
import { profileGroup } from "../../shared/profileListing";
import type { IpcCall, IpcResponse } from "../ipc/protocol";
import type { Agents } from ".";

type Run = (api: ApiRequestHandlers, a: Args) => Promise<object>;
const fail = (code: string, message: string) => ({ ok: false, code, message });
const some = <T>(v: T | undefined, key: string) => (v !== undefined ? { [key]: v } : {});

/** save_profile_details changes only the fields given: the handler takes them all, so the rest come from the state. */
async function saveDetails(api: ApiRequestHandlers, a: Args) {
  const s = await api.getState();
  const p = s.profiles.find((x) => x.name === a.profile);
  if (!p) return fail("not_found", `There's no profile "${a.profile}".`);
  let group = profileGroup(s, p) ?? null;
  if (typeof a.group === "string") {
    const g = s.groups.find((x) => x.name === a.group);
    if (!g) return fail("not_found", `There's no group "${a.group}". Use new_group to add it.`);
    group = g.id;
  } else if (a.group === null) group = null;
  return api.saveProfileDetails({
    profile: p.name,
    accountName: a.account_name ?? (p.accountId && s.accounts[p.accountId]?.name) ?? "",
    group,
    ...some(a.new_group, "newGroup"),
    note: a.note ?? s.profileMeta[p.name]?.note ?? "",
    ...some(a.colour, "colour"),
  });
}

const RUN: Record<AgentActionName, Run> = {
  list_bookmarks: async (api) => ({ bookmarks: (await api.getState()).bookmarks }),
  list_groups: async (api) => ({ groups: (await api.getState()).groups.map(({ id, name, colour }) => ({ id, name, ...some(colour, "colour") })) }),
  list_sso_sessions: async (api) => ({ sessions: (await api.getState()).ssoSessions }),
  list_sso_accounts: (api, a) => api.listSsoAccounts({ session: a.session }),
  profile_settings: (api, a) => api.profileSettings({ profile: a.profile }),
  save_bookmark: (api, a) => api.saveBookmark({ ...some(a.id, "id"), name: a.name, url: a.url, ...some(a.profile, "profile") }),
  delete_bookmark: (api, a) => api.deleteBookmark({ id: a.id }),
  save_group: (api, a) => api.saveGroup({ ...some(a.id, "id"), name: a.name, ...some(a.colour, "colour") }),
  delete_group: (api, a) => api.deleteGroup({ id: a.id }),
  move_group: (api, a) => api.moveGroup({ id: a.id, by: a.by }),
  save_profile_details: saveDetails,
  set_account_name: (api, a) => api.setAccountName({ accountId: a.account_id, name: a.name }),
  update_profile: (api, a) => api.updateProfile({ profile: a.profile, ...some(a.name, "name"), set: a.set }),
  duplicate_profile: (api, a) => api.duplicateProfile({ from: a.from, name: a.name, set: a.set }),
  create_role_profile: (api, a) => api.createRoleProfile({ name: a.name, roleArn: a.role_arn, sourceProfile: a.source_profile, region: a.region }),
  delete_profile: (api, a) => api.deleteProfile({ name: a.profile }),
  save_sso_session: (api, a) => api.saveSsoSession({ name: a.name, startUrl: a.start_url, region: a.region, create: a.create }),
  create_sso_profiles: (api, a) =>
    api.createSsoProfiles({ session: a.session, region: a.region, profiles: a.profiles.map((p: Args) => ({ name: p.name, accountId: p.account_id, roleName: p.role_name })) }),
  stop_session: (api, a) => api.stopSession({ profile: a.profile }),
};

export async function answerAction(api: ApiRequestHandlers, agents: Agents, call: Extract<IpcCall, { op: "action" }>): Promise<IpcResponse> {
  const a = agentAction(call.action);
  if (!a) return { ok: false, code: "bad_request", message: NO_ACTION };
  const problem = checkArgs(actionSchema(a), call.args);
  if (problem) return { ok: false, code: "bad_request", message: problem };
  const { user_request: userRequest, ...args } = call.args as Args;
  const log = (result: "done" | "failed" | "refused", note?: string) =>
    a.edit && agents.recordEdit({ caller: call.caller, agentSession: call.agentSession, what: a.what?.(args) ?? a.title, userRequest, result, ...some(note, "note") });

  const refused = await agents.editProblem(a.touches?.(args) ?? []);
  if (refused) {
    log("refused", refused);
    return { ok: false, code: "agent_denied", message: refused };
  }
  let r: object;
  try {
    r = await RUN[a.name as AgentActionName](api, args);
  } catch (err) {
    log("failed", (err as Error).message);
    return { ok: false, code: "failed", message: `${a.title} failed (${(err as Error).message}).` };
  }
  const failed = "ok" in r && r.ok === false ? (r as { message?: string }).message ?? "It failed." : undefined;
  log(failed ? "failed" : "done", failed);
  return { ok: true, action: r };
}
