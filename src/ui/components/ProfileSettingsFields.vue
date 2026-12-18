<script setup lang="ts">
// The parent owns the values, checks and saving.
import { computed, ref, useId, useSlots, watch } from "vue";
import { ChevronRight, Repeat } from "lucide-vue-next";
import { normalizeSetting, type SettingKey } from "../../shared/profileSettings";
import type { ProfileSummary, SsoAccount, SsoSessionSummary } from "../../shared/types";
import { parseRoleInput } from "../../shared/vault";
import { formatAccountId } from "@/lib/utils";
import FormField from "./ui/FormField.vue";
import Input from "./ui/Input.vue";
import NativeSelect from "./ui/NativeSelect.vue";
import RegionInput from "./ui/RegionInput.vue";

const values = defineModel<Record<SettingKey, string>>("values", { required: true });
const session = defineModel<{ startUrl: string; region: string }>("session", { required: true });
const props = defineProps<{
  profile: ProfileSummary;
  keys: readonly SettingKey[];
  errors: Partial<Record<SettingKey, string>>;
  ssoSessions: SsoSessionSummary[];
  sourceOptions: { value: string; label: string }[];
  accounts?: SsoAccount[];
  accountsHint?: string;
  /** Kept, not editable here. */
  credentialSource?: string;
  /** Another tool's command: shown, not editable. */
  command?: string;
  sessionErrors: { startUrl?: string; region?: string };
  sessionUsers: string[];
  /** What the parent's `advanced` slot has set, for the folded summary (e.g. "exported as x"). */
  advancedSet?: string[];
  /** What the parent's `advanced` slot holds, for the summary when nothing is set (e.g. "export"). */
  advancedHas?: string[];
  /** Something in the parent's `advanced` slot needs attention: unfold. */
  advancedAlert?: boolean;
}>();
const slots = useSlots();

const has = (k: SettingKey) => props.keys.includes(k);
const id = useId();
const mono = "font-mono text-[12.5px]";
/** Mono fields whose placeholder is advice, not an example value. */
const monoHint = `${mono} placeholder:font-sans placeholder:text-[13px]`;
const tidy = (k: SettingKey) => (values.value[k] = normalizeSetting(k, values.value[k]));

const sessionOptions = computed(() => props.ssoSessions.map((s) => ({ value: s.name, label: s.startUrl ? `${s.name} · ${s.startUrl}` : s.name })));
// Also shown when the profile names a session that doesn't exist.
const pickSession = computed(() => props.ssoSessions.length > 1 || !props.ssoSessions.some((s) => s.name === values.value.sso_session));
const sessionExists = computed(() => props.ssoSessions.some((s) => s.name === values.value.sso_session));
const sessionUsersText = computed(() => {
  const u = props.sessionUsers;
  return u.length > 3 ? `${u.slice(0, 2).join(", ")} and ${u.length - 2} more` : u.join(", ").replace(/, ([^,]+)$/, " and $1");
});
const sessionSummary = computed(() => [session.value.startUrl.replace(/^https?:\/\//, ""), session.value.region].filter(Boolean).join(" · "));
const sessionOpen = ref(false);
watch(
  () => Boolean(props.sessionErrors.startUrl || props.sessionErrors.region),
  (bad) => bad && (sessionOpen.value = true),
);

const roles = computed(() => props.accounts?.find((a) => a.accountId === values.value.sso_account_id)?.roles ?? []);

// Only for a typed or pasted value, not for what was already there.
const startArn = values.value.role_arn;
const role = computed(() => (values.value.role_arn && values.value.role_arn !== startArn ? parseRoleInput(values.value.role_arn) : undefined));
const parsedRole = computed(() => (role.value && !("problem" in role.value) ? role.value : undefined));

const DURATIONS = [
  { value: "900", label: "15 minutes", short: "15 min" },
  { value: "3600", label: "1 hour", short: "1 h" },
  { value: "7200", label: "2 hours", short: "2 h" },
  { value: "14400", label: "4 hours", short: "4 h" },
  { value: "28800", label: "8 hours", short: "8 h" },
  { value: "43200", label: "12 hours", short: "12 h" },
];
const CUSTOM = "custom";
const durationOptions = [{ value: "", label: "Default (1 hour)" }, ...DURATIONS, { value: CUSTOM, label: "Other…" }];
const customDuration = ref(Boolean(values.value.duration_seconds) && !DURATIONS.some((d) => d.value === values.value.duration_seconds.trim()));
const durationChoice = computed({
  get: () => (customDuration.value ? CUSTOM : values.value.duration_seconds.trim()),
  set: (v: string) => {
    customDuration.value = v === CUSTOM;
    if (v !== CUSTOM) values.value.duration_seconds = v;
  },
});
function durationText(v: string) {
  const preset = DURATIONS.find((d) => d.value === v);
  if (preset) return `${preset.short} session`;
  return `${v} s session`;
}

const ROLE_ADVANCED = ["mfa_serial", "duration_seconds", "role_session_name", "external_id"] as const;
const roleAdvanced = computed(() => has("duration_seconds"));
const showAdvanced = computed(() => roleAdvanced.value || Boolean(slots.advanced));
const advancedSummary = computed(() => {
  const set: string[] = [];
  if (roleAdvanced.value) {
    const v = values.value;
    if (v.duration_seconds.trim()) set.push(durationText(v.duration_seconds.trim()));
    if (v.mfa_serial.trim()) set.push("MFA");
    if (v.external_id.trim()) set.push("external ID");
    if (v.role_session_name.trim()) set.push(`session name ${v.role_session_name.trim()}`);
  }
  set.push(...(props.advancedSet ?? []));
  if (set.length) return set.join(" · ");
  const all = [...(roleAdvanced.value ? ["MFA", "session length", "external ID"] : []), ...(props.advancedHas ?? [])];
  return all.join(", ");
});
const advancedOpen = ref(false);
watch(
  () => props.advancedAlert || (roleAdvanced.value && ROLE_ADVANCED.some((k) => props.errors[k])),
  (bad) => bad && (advancedOpen.value = true),
  { immediate: true },
);
const fold = "group rounded-lg border bg-card/40";
const foldSummary = "flex cursor-default list-none items-center gap-1.5 px-3 py-2 text-[13px] font-medium select-none [&::-webkit-details-marker]:hidden";
</script>

<template>
  <div class="space-y-3.5" data-testid="settings-fields">
    <!-- SSO with a session block: which session, and that session's own settings (shared, folded) -->
    <template v-if="has('sso_session')">
      <FormField v-if="pickSession" label="SSO session" :error="errors.sso_session">
        <NativeSelect v-model="values.sso_session" :options="sessionOptions" data-testid="set-sso_session" />
      </FormField>
      <details
        v-if="sessionExists"
        :class="fold"
        :open="sessionOpen"
        data-testid="sso-session-fields"
        @toggle="sessionOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary :class="foldSummary">
          <ChevronRight class="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
          <span class="shrink-0">SSO session {{ values.sso_session }}</span>
          <span class="min-w-0 truncate font-normal text-muted-foreground" data-testid="session-summary">· {{ sessionSummary }}</span>
        </summary>
        <div class="space-y-3 px-3 pt-1 pb-3">
          <div class="grid grid-cols-[1fr_9rem] gap-3">
            <FormField label="Start URL" :error="sessionErrors.startUrl">
              <Input
                v-model="session.startUrl"
                :class="mono"
                spellcheck="false"
                autocomplete="off"
                :aria-invalid="Boolean(sessionErrors.startUrl)"
                data-testid="session-start-url"
                @blur="session.startUrl = normalizeSetting('sso_start_url', session.startUrl)"
              />
            </FormField>
            <FormField label="SSO region" :error="sessionErrors.region">
              <RegionInput v-model="session.region" :class="mono" :aria-invalid="Boolean(sessionErrors.region)" data-testid="session-region" />
            </FormField>
          </div>
          <p v-if="sessionUsers.length" class="text-xs text-muted-foreground" data-testid="session-shared">
            Also used by {{ sessionUsersText }}: changes apply to them too.
          </p>
        </div>
      </details>
    </template>
    <!-- SSO without a session block: its own start URL and SSO region -->
    <div v-if="has('sso_start_url')" class="grid grid-cols-[1fr_9rem] gap-3">
      <FormField label="Start URL" :error="errors.sso_start_url">
        <Input
          v-model="values.sso_start_url"
          :class="mono"
          spellcheck="false"
          autocomplete="off"
          :aria-invalid="Boolean(errors.sso_start_url)"
          data-testid="set-sso_start_url"
          @blur="tidy('sso_start_url')"
        />
      </FormField>
      <FormField label="SSO region" :error="errors.sso_region">
        <RegionInput v-model="values.sso_region" :class="mono" :aria-invalid="Boolean(errors.sso_region)" data-testid="set-sso_region" />
      </FormField>
    </div>
    <div v-if="has('sso_account_id')">
      <div class="grid grid-cols-[1fr_1fr_9rem] gap-3">
        <FormField label="Account ID" :error="errors.sso_account_id">
          <Input
            v-model="values.sso_account_id"
            :class="mono"
            :list="accounts?.length ? `${id}-accounts` : undefined"
            inputmode="numeric"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(errors.sso_account_id)"
            data-testid="set-sso_account_id"
          />
          <datalist v-if="accounts?.length" :id="`${id}-accounts`">
            <option v-for="a in accounts" :key="a.accountId" :value="a.accountId">{{ a.accountName }}</option>
          </datalist>
        </FormField>
        <FormField label="Role" :error="errors.sso_role_name">
          <Input
            v-model="values.sso_role_name"
            :class="mono"
            :list="roles.length ? `${id}-roles` : undefined"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(errors.sso_role_name)"
            data-testid="set-sso_role_name"
          />
          <datalist v-if="roles.length" :id="`${id}-roles`">
            <option v-for="r in roles" :key="r" :value="r" />
          </datalist>
        </FormField>
        <FormField label="Region" :error="errors.region">
          <RegionInput v-model="values.region" :class="mono" :aria-invalid="Boolean(errors.region)" data-testid="set-region" />
        </FormField>
      </div>
      <p v-if="accountsHint" class="mt-1 text-xs text-muted-foreground" data-testid="accounts-hint">{{ accountsHint }}</p>
    </div>

    <FormField v-if="has('role_arn')" label="Role ARN" :error="errors.role_arn">
      <Input
        v-model="values.role_arn"
        :class="mono"
        placeholder="arn:aws:iam::123456789012:role/Admin or a switch-role link"
        spellcheck="false"
        autocomplete="off"
        :aria-invalid="Boolean(errors.role_arn)"
        data-testid="set-role_arn"
        @blur="tidy('role_arn')"
      />
      <template v-if="parsedRole" #hint>
        <span class="flex items-center gap-1.5" data-testid="role-parsed">
          <Repeat class="size-3" /> {{ parsedRole.roleName }} in account {{ formatAccountId(parsedRole.accountId) }}
        </span>
      </template>
    </FormField>
    <div v-if="has('role_arn')" class="grid grid-cols-[1fr_9rem] gap-3">
      <FormField v-if="has('source_profile')" label="Assume it with" :error="errors.source_profile">
        <NativeSelect v-model="values.source_profile" :options="sourceOptions" data-testid="set-source_profile" />
      </FormField>
      <FormField v-else label="Credentials from" hint="credential_source, set by hand in the AWS config.">
        <Input :model-value="credentialSource" :class="mono" disabled data-testid="credential-source" />
      </FormField>
      <FormField label="Region" :error="errors.region">
        <RegionInput v-model="values.region" :class="mono" :aria-invalid="Boolean(errors.region)" data-testid="set-region" />
      </FormField>
    </div>

    <!-- Another tool's credential_process, and the region -->
    <div v-if="command" class="grid grid-cols-[1fr_9rem] gap-3">
      <FormField label="Command" hint="Another tool's credential_process, set by hand in the AWS config.">
        <Input :model-value="command" :class="mono" disabled data-testid="credential-command" />
      </FormField>
      <FormField label="Region" :error="errors.region">
        <RegionInput v-model="values.region" :class="mono" :aria-invalid="Boolean(errors.region)" data-testid="set-region" />
      </FormField>
    </div>

    <!-- Access keys and the rest: region, and the user's MFA device -->
    <div v-if="!command && !has('role_arn') && !has('sso_account_id')" class="grid grid-cols-[9rem_1fr] gap-3">
      <FormField label="Region" :error="errors.region">
        <RegionInput v-model="values.region" :class="mono" :aria-invalid="Boolean(errors.region)" data-testid="set-region" />
      </FormField>
      <FormField
        v-if="has('mfa_serial')"
        label="MFA device"
        :error="errors.mfa_serial"
        :hint="profile.vault && !values.mfa_serial.trim() ? 'Without one, its sessions can\'t call IAM.' : undefined"
      >
        <Input
          v-model="values.mfa_serial"
          :class="mono"
          placeholder="arn:aws:iam::123456789012:mfa/name"
          spellcheck="false"
          autocomplete="off"
          :aria-invalid="Boolean(errors.mfa_serial)"
          data-testid="set-mfa_serial"
        />
      </FormField>
    </div>

    <!-- Advanced: the role's rarely used settings, plus whatever the parent adds (export) -->
    <details
      v-if="showAdvanced"
      :class="fold"
      :open="advancedOpen"
      data-testid="advanced"
      @toggle="advancedOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary :class="foldSummary">
        <ChevronRight class="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <span class="shrink-0">Advanced</span>
        <span v-if="advancedSummary" class="min-w-0 truncate font-normal text-muted-foreground" data-testid="advanced-summary">· {{ advancedSummary }}</span>
      </summary>
      <div class="space-y-3.5 px-3 pt-1 pb-3">
        <template v-if="roleAdvanced">
          <div class="grid grid-cols-2 gap-3">
            <FormField label="Session length" :error="errors.duration_seconds">
              <NativeSelect v-model="durationChoice" :options="durationOptions" data-testid="set-duration" />
              <Input
                v-if="customDuration"
                v-model="values.duration_seconds"
                :class="[mono, 'mt-2']"
                inputmode="numeric"
                placeholder="Seconds, 900 to 43200"
                autocomplete="off"
                :aria-invalid="Boolean(errors.duration_seconds)"
                data-testid="set-duration_seconds"
              />
            </FormField>
            <FormField label="Session name" :error="errors.role_session_name">
              <Input
                v-model="values.role_session_name"
                :class="monoHint"
                placeholder="Shows in CloudTrail"
                spellcheck="false"
                autocomplete="off"
                :aria-invalid="Boolean(errors.role_session_name)"
                data-testid="set-role_session_name"
              />
            </FormField>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <FormField label="MFA device for the role" :error="errors.mfa_serial">
              <Input
                v-model="values.mfa_serial"
                :class="monoHint"
                placeholder="Only if the role asks for it"
                spellcheck="false"
                autocomplete="off"
                :aria-invalid="Boolean(errors.mfa_serial)"
                data-testid="set-mfa_serial"
              />
            </FormField>
            <FormField label="External ID" :error="errors.external_id">
              <Input
                v-model="values.external_id"
                :class="monoHint"
                placeholder="If the role's owner gave you one"
                spellcheck="false"
                autocomplete="off"
                :aria-invalid="Boolean(errors.external_id)"
                data-testid="set-external_id"
              />
            </FormField>
          </div>
        </template>
        <slot name="advanced" />
      </div>
    </details>
  </div>
</template>
