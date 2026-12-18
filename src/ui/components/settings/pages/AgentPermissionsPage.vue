<script setup lang="ts">
// A profile follows its group, and a group the default, unless it has a rule of its own.
import { computed } from "vue";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import { AGENT_RULE_OPTIONS, agentRuleOptions, GRANT_OPTIONS, isAgentRule, type AgentGrant, type AgentRule, type AgentRuleTarget } from "../../../../shared/agents";
import { DEFAULT_SECURITY } from "../../../../shared/agentSecurity";
import { buildListing, displayName, type ListedGroup } from "../../../../shared/profileListing";
import type { ProfileSummary } from "../../../../shared/types";
import type { AppStore } from "../../../composables/useAppState";
import { useToggleSet } from "../../../composables/useToggleSet";
import { plural } from "@/lib/utils";
import ErrorNote from "../../ui/ErrorNote.vue";
import NativeSelect from "../../ui/NativeSelect.vue";
import GroupAvatar from "../../GroupAvatar.vue";
import AgentRememberedSection from "../AgentRememberedSection.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const state = computed(() => props.store.state.value!);
const { error, attempt, reverted } = useAttempt();

const defaultGrant = computed({
  get: () => state.value.settings.agentDefaultGrant,
  set: (v: AgentGrant) => void attempt(props.store.saveSettings({ agentDefaultGrant: v })),
});
const setRule = (target: AgentRuleTarget, rule: string | null) =>
  attempt(props.store.changeAgentSecurity({ kind: "rule", target, rule: isAgentRule(rule) ? rule : null }));
const security = computed(() => state.value.agents.security ?? DEFAULT_SECURITY);
const forget = (id: string) => void attempt(props.store.changeAgentSecurity({ kind: "forget", id }));

const defaultRule = computed({
  get: () => state.value.agents.defaultRule,
  set: (rule: AgentRule) => void setRule({ scope: "default" }, rule),
});

const listing = computed(() => buildListing(state.value.profiles.filter((p) => !p.legacy), state.value));

/** Everything starts folded. Without groups there is no header to unfold. */
const opened = useToggleSet();
const key = (g: ListedGroup) => g.id ?? "-";
const isOpen = (g: ListedGroup) => !hasGroups.value || opened.isOpen(key(g));

const ruleOf = (p: ProfileSummary) => security.value.profiles[p.name] ?? "";
const groupRule = (g: ListedGroup) => (g.id ? (security.value.groups[g.id] ?? "") : "");
const orgGroup = (g: ListedGroup) => state.value.groups.find((x) => x.id === g.id) ?? { id: g.id ?? "-", name: g.name ?? "" };
const options = (g?: ListedGroup) => agentRuleOptions(state.value.agents.defaultRule, g?.id ? { name: g.name ?? "", agent: security.value.groups[g.id] } : undefined);
const profilesIn = (g: ListedGroup) => g.accounts.flatMap((a) => a.profiles.map((p) => ({ p, account: a.name })));
const ownIn = (g: ListedGroup) => profilesIn(g).filter(({ p }) => ruleOf(p)).length;
const label = (p: ProfileSummary) => {
  const shown = displayName(state.value, p);
  return shown !== p.name ? shown : undefined;
};
const hasGroups = computed(() => state.value.groups.length > 0);
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="What agents may use">
      <SettingsRow
        title="Default"
        description="Every group and profile without a rule of its own."
        info="Ask shows a prompt here. Allow lets agents use the profile without a prompt. An agent that ignores the rules can still read the AWS files itself. IAM is the real limit, so give the agent a read-only role."
        data-testid="agents-default"
      >
        <NativeSelect :key="reverted" v-model="defaultRule" :options="AGENT_RULE_OPTIONS" class="w-44" aria-label="Default rule for agents" data-testid="agents-default-rule" />
      </SettingsRow>
      <SettingsRow
        title="Default answer"
        description="The main button when an agent asks. Enter picks it."
        info="Until session ends shows only for a profile with an SSO or vault session. Without one, Allow 10 min is the main button."
        data-testid="agents-default-grant-row"
      >
        <NativeSelect :key="reverted" v-model="defaultGrant" :options="GRANT_OPTIONS" class="w-44" aria-label="Default answer for agents" data-testid="agents-default-grant" />
      </SettingsRow>
    </SettingsSection>

    <section>
      <h3 class="mb-2.5 px-1 text-[15px] font-semibold tracking-tight">{{ hasGroups ? "Groups and profiles" : "Profiles" }}</h3>
      <div class="space-y-3">
        <div v-for="g in listing" :key="key(g)" class="overflow-hidden rounded-lg border bg-card shadow-xs" data-testid="agents-group" :data-group="g.id ?? ''">
          <div v-if="hasGroups" :class="['flex items-center gap-2 py-2 pr-4 pl-2', isOpen(g) && 'border-b bg-muted/30']">
            <button
              class="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
              :aria-expanded="isOpen(g)"
              data-testid="agents-group-toggle"
              @click="opened.toggle(key(g))"
            >
              <component :is="isOpen(g) ? ChevronDown : ChevronRight" class="size-3.5 shrink-0 text-muted-foreground" />
              <GroupAvatar v-if="g.id" :group="orgGroup(g)" :size="20" />
              <span :class="['truncate text-[13px] font-semibold', !g.id && 'text-muted-foreground']" data-testid="agents-group-name">{{ g.id ? g.name : "Ungrouped" }}</span>
              <span class="shrink-0 text-xs text-muted-foreground">
                · {{ plural(profilesIn(g).length, "profile", "profiles") }}<template v-if="ownIn(g)"> · {{ ownIn(g) }} with their own rule</template>
              </span>
            </button>
            <NativeSelect
              v-if="g.id"
              :key="reverted"
              :model-value="groupRule(g)"
              :options="options()"
              class="w-52"
              :aria-label="`Rule for the group ${g.name}`"
              data-testid="agents-group-rule"
              @update:model-value="(v) => void setRule({ scope: 'group', id: g.id! }, v)"
            />
          </div>
          <template v-if="isOpen(g)">
            <p v-if="!profilesIn(g).length" class="px-4 py-3 text-center text-xs text-muted-foreground">No profiles in this group.</p>
            <div class="divide-y">
              <div v-for="{ p, account } in profilesIn(g)" :key="p.name" :class="['flex items-center gap-3 py-1.5 pr-4', hasGroups ? 'pl-12' : 'pl-4']" data-testid="agents-profile">
                <div class="min-w-0 flex-1 truncate text-[13px]">
                  <span class="font-mono text-[12.5px]">{{ p.name }}</span>
                  <span v-if="label(p) || account" class="text-muted-foreground"> · {{ label(p) ?? account }}</span>
                </div>
                <NativeSelect
                  :key="reverted"
                  :model-value="ruleOf(p)"
                  :options="options(g)"
                  class="w-52"
                  :aria-label="`Rule for ${p.name}`"
                  data-testid="agents-profile-rule"
                  @update:model-value="(v) => void setRule({ scope: 'profile', name: p.name }, v)"
                />
              </div>
            </div>
          </template>
        </div>
      </div>
    </section>

    <AgentRememberedSection :store="store" @forget="forget" />

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
  </div>
</template>
