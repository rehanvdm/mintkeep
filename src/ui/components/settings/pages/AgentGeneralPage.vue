<script setup lang="ts">
// The vault keeps all three switches.
import { computed, ref } from "vue";
import { Braces, Copy, TriangleAlert } from "lucide-vue-next";
import { SCOPED_IAM_STATEMENT } from "../../../../shared/agentPolicy";
import { DEFAULT_SECURITY } from "../../../../shared/agentSecurity";
import type { AppStore } from "../../../composables/useAppState";
import { cn, isMac } from "@/lib/utils";
import Button from "../../ui/Button.vue";
import ErrorNote from "../../ui/ErrorNote.vue";
import Switch from "../../ui/Switch.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const settings = computed(() => props.store.state.value!.settings);
const { error, attempt } = useAttempt();

const enforce = computed({
  get: () => settings.value.guardHook,
  set: (v: boolean) => void attempt(props.store.saveSettings({ guardHook: v })),
});
const security = computed(() => props.store.state.value!.agents.security ?? DEFAULT_SECURITY);
const scopedOnly = computed({
  get: () => security.value.scopedOnly,
  set: (on: boolean) => void attempt(props.store.changeAgentSecurity({ kind: "scopedOnly", on })),
});
const perChat = computed({
  get: () => security.value.perChat,
  set: (on: boolean) => void attempt(props.store.changeAgentSecurity({ kind: "perChat", on })),
});
const promptSound = computed({
  get: () => settings.value.promptSound,
  set: (on: boolean) => void attempt(props.store.saveSettings({ promptSound: on })),
});
const promptBadge = computed({
  get: () => settings.value.promptBadge,
  set: (on: boolean) => void attempt(props.store.saveSettings({ promptBadge: on })),
});
/** Ready for IAM's JSON editor. Copied on one line, because copyText takes no line breaks. */
const iamPolicy = { Version: "2012-10-17", Statement: [JSON.parse(SCOPED_IAM_STATEMENT)] };
const IAM_POLICY = JSON.stringify(iamPolicy, null, 2);
const showIam = ref(false);
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Guard hook">
      <SettingsRow
        title="Enforce guard hook"
        info="The guard hook blocks the agent from reading the files in ~/.aws and from commands that print credentials or tokens, so AWS access goes through MintKeep and --profile."
        data-testid="guard-switch-row"
      >
        <template #description>
          <span v-if="!enforce" class="flex items-center gap-1 text-amber-600 dark:text-amber-500" data-testid="guard-off">
            <TriangleAlert class="size-3.5 shrink-0" /> Off: the hook lets every tool call through.
          </span>
          <template v-else>Turn off to pause the hook for every agent that has it.</template>
        </template>
        <Switch v-model="enforce" aria-label="Enforce guard hook" data-testid="guard-switch" />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="Scoped credentials">
      <SettingsRow title="Scoped credentials only" data-testid="agents-scoped-row">
        <template #description>
          <span v-if="!scopedOnly" class="flex items-center gap-1 text-amber-600 dark:text-amber-500" data-testid="agents-scoped-off">
            <TriangleAlert class="size-3.5 shrink-0" /> Off: agents can use a profile's own credentials.
          </span>
          <template v-else>Agents send a policy and get credentials cut down to it.</template>
        </template>
        <Switch v-model="scopedOnly" aria-label="Scoped credentials only" data-testid="agents-scoped-switch" />
      </SettingsRow>
      <SettingsRow
        title="Required IAM permission"
        info="MintKeep uses it to cut credentials down to the agent's policy. Without it, the agent gets an error."
        data-testid="agents-scoped-iam"
      >
        <template #description>
          Every role or user that wants scoped credentials needs this policy.
        </template>
        <Button
          variant="outline"
          size="icon"
          :class="cn('size-7', showIam ? 'bg-accent text-foreground' : 'text-muted-foreground')"
          :aria-expanded="showIam"
          title="Show the IAM policy"
          aria-label="Show the IAM policy"
          data-testid="agents-scoped-iam-show"
          @click="showIam = !showIam"
        >
          <Braces class="size-3.5" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          class="size-7 text-muted-foreground"
          title="Copy the IAM policy"
          aria-label="Copy the IAM policy"
          data-testid="agents-scoped-iam-copy"
          @click="store.copyText(JSON.stringify(iamPolicy), 'the IAM policy')"
        >
          <Copy class="size-3.5" />
        </Button>
        <template v-if="showIam" #below>
          <pre
            class="selectable overflow-auto rounded-md border bg-muted/30 px-3.5 py-3 font-mono text-[11.5px] leading-[1.6] text-foreground/90"
            data-testid="agents-scoped-iam-policy"
            >{{ IAM_POLICY }}</pre
          >
        </template>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="Chats">
      <SettingsRow
        title="Separate access per chat"
        :description="
          perChat
            ? 'Access you allow works only in the chat that asked. A new chat asks you again.'
            : 'Access you allow works in every chat of that agent.'
        "
        info="Works with Claude Code, Codex, Amp and Goose. They tell MintKeep which chat asks. In other agents, all chats share access. Changing this ends all agent access now."
        data-testid="agents-per-chat-row"
      >
        <Switch v-model="perChat" aria-label="Separate access per chat" data-testid="agents-per-chat-switch" />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="When an agent asks">
      <SettingsRow
        title="Play a sound"
        description="When an agent or a terminal waits for your answer, or an unattended run is blocked."
        data-testid="agents-prompt-sound-row"
      >
        <Switch v-model="promptSound" aria-label="Play a sound" data-testid="agents-prompt-sound-switch" />
      </SettingsRow>
      <SettingsRow
        title="Show a count"
        :description="isMac ? 'The dock icon shows how many questions and blocked runs wait.' : 'The window title shows how many questions and blocked runs wait.'"
        data-testid="agents-prompt-badge-row"
      >
        <Switch v-model="promptBadge" aria-label="Show a count" data-testid="agents-prompt-badge-switch" />
      </SettingsRow>
    </SettingsSection>

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
  </div>
</template>
