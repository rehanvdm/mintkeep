<script setup lang="ts">
// In mode `duplicate` the same form makes a new profile from this one. `pick-source` shows a "Duplicate from" picker
// first.
import { computed, nextTick, ref, shallowRef, watch, type Ref } from "vue";
import { ArrowLeft, LoaderCircle, Plus, Search } from "lucide-vue-next";
import {
  blockingProblems,
  changesCredentials,
  editableKeys,
  normalizeSetting,
  roleConfigChanges,
  SETTING_LABEL,
  settingsProblems,
  sourceCandidates,
  valueProblem,
  type SettingChanges,
  type SettingKey,
  type SettingValues,
} from "../../shared/profileSettings";
import { exportNameProblem, hiddenNameProblem, oldExportOf } from "../../shared/exports";
import { KIND_LABEL, canDuplicate, duplicateName, kindText } from "../../shared/profileListing";
import { nameProblem } from "../../shared/sso";
import type { ProfileSettingLine, ProfileSummary, SsoAccount } from "../../shared/types";
import type { ColourId } from "../../shared/colours";
import { AGENT_RULE_LABEL, agentRuleOptions, DEFAULT_AGENT_RULE, type AgentRule } from "../../shared/agents";
import { groupOf } from "../../core/meta";
import { accessKeysProblem, APP_ROLE_KEYS, hasVaultKeys, parseRoleInput, VAULT_SSO_KEYS } from "../../shared/vault";
import { credentialProcessCommand } from "../../core/awsConfig/profiles";
import type { AppStore } from "../composables/useAppState";
import { useAccountLookup } from "../composables/useAccountLookup";
import { useBusy } from "../composables/useBusy";
import { formatAccountId, plural } from "@/lib/utils";
import { previewFiles } from "../../shared/profilePreview";
import ProfilePreview from "./ProfilePreview.vue";
import ProfileSettingsFields from "./ProfileSettingsFields.vue";
import AccessKeysField from "./vault/AccessKeysField.vue";
import Button from "./ui/Button.vue";
import ColourSwatches from "./ui/ColourSwatches.vue";
import ErrorNote from "./ui/ErrorNote.vue";
import FormField from "./ui/FormField.vue";
import Input from "./ui/Input.vue";
import Modal from "./ui/Modal.vue";
import NativeSelect from "./ui/NativeSelect.vue";

/** `pick-source`: `profile` is ignored, the user chooses the source in the dialog. */
export type EditMode = "edit" | "duplicate" | "pick-source";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; profile?: ProfileSummary; mode?: EditMode }>();
const emit = defineEmits<{
  back: [];
  /** The parent opens the group dialog and calls `use` with the new group. */
  newGroup: [use: (id: string) => void];
}>();

const NEW = "__new__";
const NONE = "";
const ALL_KEYS = Object.keys(SETTING_LABEL) as SettingKey[];
const blank = () => Object.fromEntries(ALL_KEYS.map((k) => [k, ""])) as Record<SettingKey, string>;

/** As it was when the dialog opened: a rename takes it out of the state. */
const p = shallowRef<ProfileSummary>();
const duplicating = ref(false);
/** "" = none yet. */
const source = ref("");
const picking = ref(false);
/** The profile was created, but a later step failed: a retry doesn't create it again. */
const created = ref<string>();
const lines = ref<ProfileSettingLine[]>();
const loadError = ref<string>();
const initial = ref<SettingValues>({});
const values = ref(blank());
const name = ref("");
const accountName = ref("");
const group = ref<string>(NONE);
const note = ref("");
const colour = ref<ColourId | null>(null);
/** "" = off. */
const exportAs = ref("");
/** "" = follow its group / the default. */
const agentRule = ref<AgentRule | "">("");
/** undefined = unchanged. */
const newKeys = ref<{ accessKeyId: string; secretAccessKey: string }>();
const accounts = ref<SsoAccount[]>();
const accountsHint = ref<string>();
const showErrors = ref(false);
const { busy, error, run } = useBusy();
// The error shows at the end of the form: scroll to it, or a failed Save looks like nothing happened.
const errorNote = ref<InstanceType<typeof ErrorNote>>();
watch(error, async (e) => {
  if (!e) return;
  await nextTick();
  (errorNote.value?.$el as HTMLElement | undefined)?.scrollIntoView?.({ block: "nearest" });
});
const nameInput = ref<InstanceType<typeof Input>>();

const state = computed(() => props.store.state.value);
const profiles = computed(() => state.value?.profiles ?? []);
const configValue = (key: string) => lines.value?.find((l) => l.file === "config" && l.key === key)?.value;
const credentialSource = computed(() => (p.value?.kind === "role" ? configValue("credential_source") : undefined));
const keys = computed(() =>
  p.value ? editableKeys(p.value.kind, { ssoSession: Boolean(initial.value.sso_session), credentialSource: Boolean(credentialSource.value) }) : [],
);

const normalized = computed(() => Object.fromEntries(keys.value.map((k) => [k, normalizeSetting(k, values.value[k])])) as Record<SettingKey, string>);
const changes = computed<SettingChanges>(() => {
  const out: SettingChanges = {};
  for (const k of keys.value) if (normalized.value[k] !== (initial.value[k] ?? "")) out[k] = normalized.value[k] || null;
  return out;
});
const changedKeys = computed(() => Object.keys(changes.value) as SettingKey[]);
const merged = computed(() => Object.fromEntries(Object.entries(normalized.value).filter(([, v]) => v)) as SettingValues);
const roleShape = computed(() =>
  p.value ? roleConfigChanges(p.value, changes.value, merged.value, profiles.value, credentialProcessCommand(state.value?.cliTool.path ?? "mintkeep", name.value || p.value.name)) : undefined,
);
const blocking = computed(() => {
  if (!p.value) return [];
  const problems = settingsProblems(keys.value, merged.value, { profile: p.value, profiles: profiles.value, ssoSessions: state.value?.ssoSessions ?? [] });
  return blockingProblems(problems, changedKeys.value);
});
const fieldErrors = computed(() => Object.fromEntries(blocking.value.filter(([k]) => showErrors.value || (k === "role_arn" && values.value.role_arn))));
const sourceOptions = computed(() =>
  p.value
    ? sourceCandidates(profiles.value, p.value.name).map((x) => ({ value: x.name, label: `${x.name} · ${x.vault ? "Vault" : KIND_LABEL[x.kind]}` }))
    : [],
);

const renaming = computed(() => Boolean(p.value && !duplicating.value && name.value !== p.value.name));
const newName = computed(() => duplicating.value || renaming.value);
/** Exported sections aren't in the list, so the error names their owner. */
const exportOwner = computed(() => Object.entries(state.value?.profileMeta ?? {}).find(([, m]) => m.exportAs === name.value)?.[0]);
/** The new name is the old CloudGlance app's export of this profile: the rename removes that export. */
const takesOldExport = computed(() => renaming.value && oldExportOf(state.value?.hiddenProfiles ?? {}, name.value) === p.value?.name);
const nameError = computed(() => {
  if (!newName.value || created.value) return undefined;
  const hidden = state.value?.hiddenProfiles ?? {};
  // Our own exports are checked below, against the export names in the app's data.
  const hiddenProblem = takesOldExport.value || (hidden[name.value]?.kind === "export" && exportOwner.value) ? undefined : hiddenNameProblem(hidden, name.value);
  const problem = nameProblem(name.value) ?? (profiles.value.some((x) => x.name === name.value) ? "A profile with this name already exists" : hiddenProblem);
  if (problem || !exportOwner.value) return problem;
  if (duplicating.value || exportOwner.value !== p.value?.name) return `${exportOwner.value} exports its credentials to ${name.value}. Change its export name first`;
  // Its own export name: fine once the export below moves away from it (that's saved first).
  return exportAs.value.trim() === name.value ? "This profile's credentials are exported under that name. Change or clear the export name below first" : undefined;
});
/** The account the profile will be in after saving (a new account ID or role ARN moves it). */
const newAccountId = computed(() => {
  if (!p.value) return undefined;
  if (p.value.kind === "sso") return normalized.value.sso_account_id || undefined;
  if (p.value.kind === "role") {
    const r = parseRoleInput(normalized.value.role_arn);
    return "problem" in r ? p.value.accountId : r.accountId;
  }
  return p.value.accountId;
});
/** Look up: only for the account the profile is in now (the credentials are for that one). */
const canLookUp = computed(() => Boolean(p.value?.canOpenConsole && newAccountId.value && newAccountId.value === p.value.accountId));
const { looking: lookingUp, error: lookupError, lookUp, reset: resetLookup } = useAccountLookup(props.store);
async function lookUpAccountName() {
  if (!p.value) return;
  const found = await lookUp(p.value.name);
  if (found === undefined) return;
  accountName.value = found;
}
const sharedBy = computed(() => profiles.value.filter((x) => newAccountId.value && x.accountId === newAccountId.value && x.name !== p.value?.name).length + 1);
const baseMeta = computed(() => {
  const id = newAccountId.value;
  const s = state.value;
  const account = id ? s?.accounts[id] : undefined;
  return {
    accountName: account?.name ?? "",
    group: (p.value && s && groupOf({ accounts: s.accounts, profiles: s.profileMeta }, { name: p.value.name, accountId: id })) || NONE,
    note: (p.value && s?.profileMeta[p.value.name]?.note) ?? "",
    colour: (p.value && s?.profileMeta[p.value.name]?.colour) ?? null,
  };
});
const groupOptions = computed(() => [
  { value: NONE, label: "No group" },
  ...(state.value?.groups ?? []).map((g) => ({ value: g.id, label: g.name })),
  { value: NEW, label: "New group…" },
]);
/** Only what the subtitle doesn't say. */
const accountHint = computed(() => {
  const id = newAccountId.value;
  if (!id) return undefined;
  if (duplicating.value || id !== p.value?.accountId) return `Account ${formatAccountId(id)}.`;
  return sharedBy.value > 1 ? `For all ${plural(sharedBy.value, "profile", "profiles")} in this account.` : undefined;
});
const metaChanged = computed(
  () =>
    accountName.value.trim() !== baseMeta.value.accountName ||
    group.value !== baseMeta.value.group ||
    note.value !== baseMeta.value.note ||
    colour.value !== baseMeta.value.colour,
);
const profileChanged = computed(() => changedKeys.value.length > 0 || renaming.value || Boolean(roleShape.value?.switched));

const canExport = computed(() => Boolean(p.value?.canOpenConsole && !duplicating.value));
const baseExport = computed(() => (p.value && state.value?.profileMeta[p.value.name]?.exportAs) ?? "");
/** The vault doesn't have the saved export name, so nothing is exported: saving it again allows it. */
const exportRefused = computed(() => {
  const exports = state.value?.agents.security?.exports;
  return Boolean(exports && p.value && baseExport.value && exports[p.value.name] !== baseExport.value);
});
const exportChanged = computed(() => canExport.value && (exportAs.value.trim() !== baseExport.value || exportRefused.value));
const exportError = computed(() => {
  const v = exportAs.value.trim();
  if (!v || !p.value || !exportChanged.value) return undefined;
  if (v === name.value) return "Use another name than the profile's own";
  return exportNameProblem(v, p.value.name, profiles.value, state.value?.profileMeta ?? {});
});

const canAgent = computed(() => Boolean(p.value && !p.value.legacy && !duplicating.value));
const baseAgent = computed<AgentRule | "">(() => (p.value && state.value?.agents.security?.profiles[p.value.name]) || "");
const agentChanged = computed(() => canAgent.value && agentRule.value !== baseAgent.value);
// Agents and other windows change the app's data while the dialog is open, and a move to another account changes
// what it shows: a field the user left alone follows, so Save doesn't write the old value back. Not while saving:
// a rename passes through states where the profile has no details.
function follow<T>(field: Ref<T>, base: () => T) {
  watch(
    base,
    (next, prev) => {
      if (!busy.value && field.value === prev) field.value = next;
    },
    { flush: "sync" },
  );
}
follow(accountName, () => baseMeta.value.accountName);
follow(group, () => baseMeta.value.group);
follow(note, () => baseMeta.value.note);
follow(colour, () => baseMeta.value.colour);
follow(exportAs, () => baseExport.value);
follow(agentRule, () => baseAgent.value);
const agentOptions = computed(() => {
  const s = state.value;
  const x = p.value;
  const g = s && x ? s.groups.find((y) => y.id === groupOf({ accounts: s.accounts, profiles: s.profileMeta }, x)) : undefined;
  return agentRuleOptions(s?.agents.defaultRule ?? DEFAULT_AGENT_RULE, g && { name: g.name, agent: s?.agents.security?.groups[g.id] });
});

// Shared by every profile that uses the session, so saved to its own block.
const sessionForm = ref({ startUrl: "", region: "" });
const selectedSession = computed(() =>
  keys.value.includes("sso_session") ? state.value?.ssoSessions.find((s) => s.name === values.value.sso_session) : undefined,
);
function resetSession() {
  sessionForm.value = { startUrl: selectedSession.value?.startUrl ?? "", region: selectedSession.value?.region ?? "" };
}
watch(() => values.value.sso_session, resetSession);
const sessionEdit = computed(() => {
  const s = selectedSession.value;
  if (!s) return undefined;
  const startUrl = normalizeSetting("sso_start_url", sessionForm.value.startUrl);
  const region = sessionForm.value.region.trim();
  const changed = startUrl !== (s.startUrl ?? "") || region !== (s.region ?? "");
  const problems = {
    startUrl: startUrl ? valueProblem("sso_start_url", startUrl) : "Required",
    region: region ? valueProblem("sso_region", region) : "Required",
  };
  return { name: s.name, startUrl, region, changed, urlChanged: startUrl !== (s.startUrl ?? ""), problems };
});
const sessionChanged = computed(() => Boolean(sessionEdit.value?.changed));
const sessionErrors = computed(() => (showErrors.value && sessionEdit.value?.changed ? sessionEdit.value.problems : {}));
const sessionUsers = computed(() =>
  profiles.value.filter((x) => x.kind === "sso" && x.ssoSession === values.value.sso_session && x.name !== p.value?.name).map((x) => x.name),
);
const awsChanged = computed(() => profileChanged.value || sessionChanged.value);
const problemCount = computed(() => blocking.value.length + Object.values(sessionErrors.value).filter(Boolean).length);

const session = computed(() => {
  const s = state.value?.sessions.find((x) => x.profile === p.value?.name);
  return s && Date.parse(s.expiresAt) > Date.now() ? s : undefined;
});
const ssoSession = computed(() => state.value?.ssoSessions.find((s) => s.name === p.value?.ssoSession));
const preview = computed(() => {
  const x = p.value;
  const edit = sessionEdit.value;
  if (!x || !lines.value) return [];
  return previewFiles({
    profile: x.name,
    // A duplicate is made from the config file only.
    lines: duplicating.value ? lines.value.filter((l) => l.file === "config") : lines.value,
    changes: roleShape.value?.changes ?? changes.value,
    session: edit?.changed ? edit : undefined,
    rename: newName.value ? name.value : undefined,
    paths: { config: state.value?.configFile, credentials: state.value?.credentialsFile },
  });
});

const effects = computed(() => {
  const x = p.value;
  if (!x) return [];
  const out: string[] = [];
  if (duplicating.value) {
    if (hasVaultKeys(x)) out.push("Its access keys are copied in the vault under the new name.");
    if (sessionEdit.value?.changed) out.push(`The ${sessionEdit.value.name} session changes for every profile that uses it.`);
    return out;
  }
  if (roleShape.value?.switched) {
    out.push(
      roleShape.value.appRole
        ? "It moves to the vault with its source: MintKeep assumes it with the vault keys, for its full session."
        : "It leaves the vault: the AWS CLI assumes it with its new source.",
    );
  }
  if (newKeys.value) out.push("The new access keys are checked with AWS, then replace the old ones in the vault.");
  if (session.value && (newKeys.value || changesCredentials(changes.value) || roleShape.value?.switched)) out.push("Its active session stops: its credentials belong to the old settings.");
  if (sessionEdit.value?.urlChanged) out.push(`You'll need to sign in to ${sessionEdit.value.name} again: the start URL changes.`);
  if (exportChanged.value) {
    const next = exportAs.value.trim();
    if (baseExport.value && baseExport.value !== next) out.push(`${baseExport.value} is removed from the AWS files.`);
    if (next) out.push(`${next} is written the next time the app gets credentials for this profile, e.g. on Start.`);
  }
  return out;
});

const sourceChoices = computed(() => [
  { value: "", label: "Choose a profile", disabled: true },
  ...profiles.value
    .filter(canDuplicate)
    .map((x) => ({ value: x.name, label: `${x.name} · ${kindText(x)}` }))
    .sort((a, b) => a.value.localeCompare(b.value)),
]);
const sourceSelect = ref<HTMLElement>();

watch(open, async (o) => {
  resetLookup();
  // New keys don't outlive the dialog.
  if (!o) return void (newKeys.value = undefined);
  picking.value = props.mode === "pick-source";
  if (picking.value) {
    source.value = "";
    p.value = undefined;
    lines.value = undefined;
    loadError.value = undefined;
    error.value = undefined;
    duplicating.value = true;
    await nextTick();
    sourceSelect.value?.querySelector("select")?.focus();
    return;
  }
  if (props.profile) await load(props.profile, props.mode === "duplicate");
});
watch(source, (s) => {
  const x = profiles.value.find((y) => y.name === s);
  if (open.value && picking.value && x) void load(x, true);
});

async function load(x: ProfileSummary, duplicate: boolean) {
  p.value = x;
  duplicating.value = duplicate;
  created.value = undefined;
  lines.value = undefined;
  loadError.value = undefined;
  error.value = undefined;
  showErrors.value = false;
  newKeys.value = undefined;
  accounts.value = undefined;
  accountsHint.value = undefined;
  resetLookup();
  const meta = state.value?.profileMeta ?? {};
  name.value = duplicating.value
    ? duplicateName(x.name, (n) => profiles.value.some((y) => y.name === n) || Object.values(meta).some((m) => m.exportAs === n))
    : x.name;
  const r = await props.store.profileSettings(x.name);
  if (p.value !== x) return;
  if (!r.ok) {
    loadError.value = r.message;
    return;
  }
  lines.value = r.lines;
  const fromConfig: SettingValues = {};
  // A role the app assumes itself keeps role_arn / source_profile under mintkeep_* names, an SSO profile in the
  // vault its sso_* keys.
  const renamed = x.appRole ? APP_ROLE_KEYS : x.kind === "sso" && x.vault ? VAULT_SSO_KEYS : {};
  const fromApp: Record<string, string> = Object.fromEntries(Object.entries(renamed).map(([k, v]) => [v, k]));
  for (const l of r.lines) {
    const key = fromApp[l.key] ?? l.key;
    if (l.file === "config" && l.value && (ALL_KEYS as string[]).includes(key)) fromConfig[key as SettingKey] = l.value;
  }
  const editable = editableKeys(x.kind, { ssoSession: Boolean(fromConfig.sso_session), credentialSource: Boolean(configValue("credential_source")) });
  initial.value = Object.fromEntries(editable.flatMap((k) => (fromConfig[k] ? [[k, fromConfig[k]]] : [])));
  values.value = { ...blank(), ...initial.value };
  resetSession();
  accountName.value = baseMeta.value.accountName;
  group.value = baseMeta.value.group;
  note.value = baseMeta.value.note;
  colour.value = baseMeta.value.colour;
  exportAs.value = baseExport.value;
  agentRule.value = baseAgent.value;
  noteShown.value = Boolean(note.value);
  await nextTick();
  nameInput.value?.focus();
  if (duplicating.value) nameInput.value?.el?.select();
  void loadAccounts(x);
}

async function loadAccounts(x: ProfileSummary) {
  const s = ssoSession.value;
  if (x.kind !== "sso" || !s) return;
  const signInHint = `Sign in to ${s.name} to pick from your accounts and roles.`;
  if (s.login.status !== "signed-in") {
    accountsHint.value = signInHint;
    return;
  }
  const r = await props.store.listSsoAccounts(s.name);
  if (!open.value || p.value !== x) return;
  if (r.ok) accounts.value = r.accounts;
  // Signed in on a refresh token only: the portal needs a fresh access token, which a sign-in gets.
  else if (r.code === "sso_login_required") accountsHint.value = signInHint;
}

/** "New group…" is made in the group dialog; the select keeps its last choice until that group exists. */
function pickGroup(e: Event) {
  if (group.value !== NEW) return;
  group.value = lastGroup;
  // The value ends where it started, so Vue won't re-render the select: reset the element itself.
  (e.target as HTMLSelectElement).value = lastGroup;
  emit("newGroup", (id) => (group.value = id));
}
/** The last real choice. Sync: `pickGroup` runs in the same change event, before a normal watcher would. */
let lastGroup = NONE;
watch(
  group,
  (g) => {
    if (g !== NEW) lastGroup = g;
  },
  { flush: "sync" },
);

/** false = failed (the error is set). */
async function saveSession() {
  const edit = sessionEdit.value;
  if (!edit?.changed) return true;
  const r = await props.store.saveSsoSession({ name: edit.name, startUrl: edit.startUrl, region: edit.region, create: false });
  if (!r.ok) error.value = r.message;
  return r.ok;
}

/** Resolves to the failure message, if any. */
async function saveDetails(target: string) {
  const r = await props.store.saveProfileDetails({
    profile: target,
    accountName: accountName.value,
    group: group.value === NONE ? null : group.value,
    note: note.value,
    colour: colour.value,
  });
  return r.ok ? undefined : r.message;
}

function submitCopy(x: ProfileSummary) {
  return run(async () => {
    let target = created.value;
    if (!target) {
      if (!(await saveSession())) return;
      const r = await props.store.duplicateProfile({ from: x.name, name: name.value.trim(), set: changes.value });
      if (!r.ok) {
        if (r.code !== "cancelled") error.value = r.message;
        return;
      }
      target = created.value = r.name;
    }
    const failed = await saveDetails(target);
    if (failed) {
      error.value = `Created ${target}, but not its details: ${failed}`;
      return;
    }
    open.value = false;
  });
}

function submit() {
  const x = p.value;
  if (!x || !lines.value) return;
  showErrors.value = true;
  if (nameError.value || problemCount.value || exportError.value || (newKeys.value && accessKeysProblem(newKeys.value))) return;
  if (duplicating.value) return submitCopy(x);
  if (!newKeys.value && !awsChanged.value && !metaChanged.value && !exportChanged.value && !agentChanged.value) {
    open.value = false;
    return;
  }
  // A step that saved something: a later failure says so. The computeds reset as steps save, so they can't tell.
  let saved = false;
  const failure = (what: string, message: string) => (saved ? `Saved ${what}: ${message}` : message);
  /** false = failed (the error is set). */
  async function saveExport(target: string) {
    const r = await props.store.setExportAs(target, exportAs.value.trim());
    if (r.ok) return (saved = true);
    if (r.code !== "cancelled") error.value = failure("the other changes, but not the export", r.message);
    return false;
  }
  // Renaming to its own export name: move the export out of the way first.
  const exportFirst = exportChanged.value && renaming.value && baseExport.value === name.value;
  return run(async () => {
    let target = x.name;
    // New keys first, under the old name: checked with AWS, so a wrong key stops the save before anything else changes.
    if (newKeys.value) {
      const r = await props.store.replaceAccessKeys({ profile: x.name, ...newKeys.value });
      if (!r.ok) {
        if (r.code !== "cancelled") error.value = r.message;
        return;
      }
      saved = true;
    }
    if (exportFirst && !(await saveExport(x.name))) return;
    const sessionEdited = sessionChanged.value;
    if (!(await saveSession())) return;
    saved ||= sessionEdited;
    if (profileChanged.value) {
      const r = await props.store.updateProfile({ profile: x.name, ...(renaming.value ? { name: name.value } : {}), set: changes.value });
      if (!r.ok) {
        if (r.code !== "cancelled") error.value = failure("the other changes, but not the AWS settings", r.message);
        return;
      }
      saved = true;
      target = r.name;
      // Saved: a retry after a failed details save only sends the details.
      p.value = { ...x, name: target };
      initial.value = Object.fromEntries(Object.entries(normalized.value).filter(([, v]) => v));
    }
    if (metaChanged.value) {
      const failed = await saveDetails(target);
      if (failed) {
        error.value = failure("the AWS settings, but not the details", failed);
        return;
      }
      saved = true;
    }
    if (exportChanged.value && !exportFirst && !(await saveExport(target))) return;
    if (agentChanged.value) {
      // A locked vault asks to unlock; Cancel leaves the dialog open with no error.
      const r = await props.store.changeAgentSecurity({ kind: "rule", target: { scope: "profile", name: target }, rule: agentRule.value || null });
      if (!r.ok) {
        if (r.code !== "cancelled") error.value = failure("the other changes, but not the agent rule", r.message);
        return;
      }
    }
    open.value = false;
  });
}

const exportAlert = computed(() => Boolean(exportError.value) || Boolean(nameError.value && exportOwner.value === p.value?.name && !duplicating.value));
const advancedSet = computed(() => [
  ...(canExport.value && exportAs.value.trim() ? [`exported as ${exportAs.value.trim()}`] : []),
  ...(canAgent.value && agentRule.value ? [`agents: ${AGENT_RULE_LABEL[agentRule.value]}`] : []),
]);
const advancedHas = computed(() => [...(canExport.value ? ["export"] : []), ...(canAgent.value ? ["agents"] : [])]);
const noteShown = ref(false);
const noteInput = ref<HTMLTextAreaElement>();
async function addNote() {
  noteShown.value = true;
  await nextTick();
  noteInput.value?.focus();
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="picking && !p ? 'Duplicate a profile' : `${duplicating ? 'Duplicate' : 'Edit'} ${p?.name ?? ''}`"
    :description="
      duplicating ? 'A new profile with the same settings. Change what differs.' : p ? [kindText(p), p.accountId && `account ${formatAccountId(p.accountId)}`].filter(Boolean).join(' · ') : undefined
    "
    class="w-[min(580px,calc(100vw-32px))]"
    data-testid="profile-edit-dialog"
  >
    <div v-if="picking" ref="sourceSelect" :class="p ? 'mb-5' : ''">
      <FormField label="Duplicate from">
        <NativeSelect v-model="source" :options="sourceChoices" data-testid="duplicate-source" />
      </FormField>
    </div>
    <template v-if="picking && !p" />
    <div v-else-if="loadError" data-testid="edit-load-error"><ErrorNote>{{ loadError }}</ErrorNote></div>
    <div v-else-if="!lines" class="flex items-center gap-2 py-6 text-[13px] text-muted-foreground" data-testid="edit-loading">
      <LoaderCircle class="size-4 animate-spin" /> Reading the AWS files…
    </div>
    <form v-else-if="p" class="space-y-4" @submit.prevent="submit">
      <div class="space-y-3.5">
        <FormField :label="duplicating ? 'New name' : 'Name'" :error="showErrors || name ? nameError : undefined">
          <Input
            ref="nameInput"
            v-model="name"
            class="font-mono text-[12.5px]"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(nameError)"
            data-testid="edit-name"
          />
        </FormField>
        <AccessKeysField v-if="!duplicating && hasVaultKeys(p)" v-model:changed="newKeys" :store="store" :profile="p.name" />
        <p v-if="p.legacy" class="text-[13px] text-muted-foreground" data-testid="edit-legacy">
          Its keys are still encrypted by the old CloudGlance app. Move them to the vault first, then edit its settings here.
        </p>
        <ProfileSettingsFields
          v-else
          v-model:values="values"
          :profile="p"
          :keys="keys"
          :errors="fieldErrors"
          :sso-sessions="state?.ssoSessions ?? []"
          :source-options="sourceOptions"
          :accounts="accounts"
          :accounts-hint="accountsHint"
          :credential-source="credentialSource"
          v-model:session="sessionForm"
          :command="p.kind === 'credential-process' ? configValue('credential_process') : undefined"
          :session-errors="sessionErrors"
          :session-users="sessionUsers"
          :advanced-set="advancedSet"
          :advanced-has="advancedHas"
          :advanced-alert="canExport && exportAlert"
        >
          <template v-if="canExport || canAgent" #advanced>
            <FormField
              v-if="canExport"
              label="Export temporary credentials as"
              hint="Also written under this name in the credentials file, for tools that only read keys there."
              :error="showErrors || exportAs ? exportError : undefined"
            >
              <Input
                v-model="exportAs"
                class="font-mono text-[12.5px]"
                :placeholder="`e.g. ${p.name}-temp`"
                spellcheck="false"
                autocomplete="off"
                :aria-invalid="Boolean(exportError)"
                data-testid="edit-export-as"
              />
            </FormField>
            <FormField
              v-if="canAgent"
              label="Coding agents"
              hint="Ask shows a prompt here when an agent wants this profile. Allow skips the prompt."
            >
              <NativeSelect v-model="agentRule" :options="agentOptions" data-testid="edit-agent-rule" />
            </FormField>
          </template>
        </ProfileSettingsFields>
      </div>

      <section class="space-y-3.5" data-testid="edit-organise">
        <div class="flex items-center gap-2 text-xs text-muted-foreground">
          <span class="shrink-0">Organise · only in this app</span>
          <span class="h-px flex-1 bg-border" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <FormField v-if="newAccountId" label="Account name" :hint="accountHint" :error="lookupError">
            <div class="flex gap-1.5">
              <Input
                v-model="accountName"
                placeholder="e.g. Production"
                maxlength="60"
                autocomplete="off"
                data-testid="details-account-name"
              />
              <Button
                v-if="canLookUp"
                type="button"
                variant="outline"
                size="icon"
                class="shrink-0"
                :disabled="lookingUp"
                title="Look up the name in AWS"
                aria-label="Look up the account name in AWS"
                data-testid="details-account-lookup"
                @click="lookUpAccountName"
              >
                <LoaderCircle v-if="lookingUp" class="size-3.5 animate-spin" />
                <Search v-else class="size-3.5" />
              </Button>
            </div>
          </FormField>
          <FormField label="Group">
            <NativeSelect v-model="group" :options="groupOptions" data-testid="details-group" @change="pickGroup" />
          </FormField>
        </div>
        <div class="flex items-center gap-3">
          <div class="flex items-center gap-2.5" data-testid="details-colour">
            <span class="text-[13px] font-medium" title="Also its Firefox container colour">Colour</span>
            <ColourSwatches v-model="colour" label="Profile colour" />
          </div>
          <Button v-if="!noteShown" variant="ghost" size="sm" class="ml-auto text-muted-foreground" data-testid="details-add-note" @click="addNote">
            <Plus class="size-3.5" /> Add note
          </Button>
        </div>
        <textarea
          v-if="noteShown"
          ref="noteInput"
          v-model="note"
          rows="2"
          maxlength="500"
          aria-label="Note"
          class="block w-full resize-y rounded-md border border-input bg-card px-2.5 py-1.5 text-[13px] shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
          placeholder="Note, e.g. “Break-glass only”"
          data-testid="details-note"
          @keydown.meta.enter.prevent="submit"
          @keydown.ctrl.enter.prevent="submit"
        />
      </section>

      <ProfilePreview :files="preview" />

      <ul v-if="effects.length" class="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground" data-testid="edit-effects">
        <li v-for="e in effects" :key="e">{{ e }}</li>
      </ul>
      <ErrorNote v-if="error" ref="errorNote" data-testid="edit-error">{{ error }}</ErrorNote>
      <p v-else-if="showErrors && problemCount" class="text-xs text-destructive" data-testid="edit-invalid">
        Fix {{ plural(problemCount, "setting", "settings") }} above first.
      </p>
      <button type="submit" class="hidden" />
    </form>
    <template #footer>
      <Button v-if="picking" variant="ghost" data-testid="duplicate-back" @click="(open = false), emit('back')"><ArrowLeft class="size-4" /> Back</Button>
      <span v-if="lines && !duplicating && (newKeys || awsChanged || metaChanged || exportChanged || agentChanged)" class="text-xs text-muted-foreground" data-testid="edit-dirty">Unsaved changes</span>
      <div class="ml-auto flex gap-2">
        <Button v-if="!picking" variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy || !lines" data-testid="edit-save" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" /> {{ duplicating ? "Create profile" : "Save" }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
