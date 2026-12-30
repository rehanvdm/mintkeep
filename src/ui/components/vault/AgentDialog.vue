<script setup lang="ts">
// Answer an "agent" prompt: a coding agent asks to use a profile. Allow 10 min ("once"), an hour, or until
// the profile's vault or SSO session ends (12 hours at most). The answer the agent's live grant got, else the one
// chosen in Settings, is the primary button, focused and ringed: Enter gives it, from the password field too. The
// other answers are in the menu next to it. Deny (or closing: X, Escape) refuses; a click outside does nothing.
// Space presses none of the answers. The agent never sees credentials either way. When the profile's keys are in a
// locked vault, the vault password is asked here too, so a yes doesn't lead straight into a second prompt.
// With a scope-down policy the dialog shows it; asking for more than a live grant shows what's new first and
// the rest folded; wildcard actions are marked, and Deny tells the agent to name each action. "Remember" saves the
// policy for this profile and agent in the vault: with the vault locked, the password field shows for that too. The
// password sits with the buttons: in the body, its focus would scroll a long policy past the reason.
import { computed, nextTick, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from "reka-ui";
import { ChevronDown, ChevronRight, LoaderCircle, TriangleAlert } from "lucide-vue-next";
import { checkPolicy, mergePolicies } from "../../../shared/agentPolicy";
import { GRANT_LABEL, GRANT_MS, grantButtons, type AgentGrant } from "../../../shared/agents";
import { colourOf } from "../../../shared/colours";
import { accountName, displayName, KIND_LABEL } from "../../../shared/profileListing";
import type { Prompt } from "../../../shared/types";
import { vaultSource } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { useVaultUnlock } from "../../composables/useVaultUnlock";
import Button from "../ui/Button.vue";
import Checkbox from "../ui/Checkbox.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import InfoTip from "../ui/InfoTip.vue";
import Modal from "../ui/Modal.vue";
import PasswordInput from "../ui/PasswordInput.vue";
import { menuClass, menuItemClass } from "../ui/menu";
import AgentPolicyView from "../AgentPolicyView.vue";
import VaultKeyField from "./VaultKeyField.vue";
import { cn, formatTime } from "@/lib/utils";

const props = defineProps<{ store: AppStore; prompt?: Prompt }>();
const emit = defineEmits<{ cancel: [] }>();

const { busy, error, run } = useBusy();
const open = computed(() => props.prompt?.kind === "agent");
const caller = computed(() => props.prompt?.caller ?? "An agent");
const profile = computed(() => props.store.state.value?.profiles.find((p) => p.name === props.prompt?.profile));
const label = computed(() => {
  const s = props.store.state.value;
  const p = profile.value;
  if (!s || !p) return props.prompt?.profile ?? "";
  return displayName(s, p);
});
const colour = computed(() => (props.prompt ? props.store.state.value?.profileMeta[props.prompt.profile]?.colour : undefined));
/** Section labels: Reason, Permissions and Vault password read as equals. */
const LABEL = "text-[13px] font-medium";
const account = computed(() => {
  const s = props.store.state.value;
  const p = profile.value;
  return s && p ? (accountName(s, p.accountId) ?? p.accountId) : undefined;
});

/**
 * Getting credentials after a yes will need the vault unlocked: its keys are in the vault (directly or as a role's
 * source) and no live session covers it. Read when the prompt opens, so the field stays while the unlock happens.
 */
function unlockNeeded(): boolean {
  const s = props.store.state.value;
  const name = props.prompt?.profile;
  if (!s || !name || s.vault.status !== "locked") return false;
  const root = vaultSource(s.profiles, name);
  return Boolean(root) && !s.vault.sessions.some((x) => x.profile === root);
}

const policy = computed(() => props.prompt?.policy);
const granted = computed(() => props.prompt?.grantedPolicy);
/** A yes adds to the live grant and keeps its later end: say so when that outlasts the shortest button. */
const lastsUntil = computed(() => {
  const until = props.prompt?.grantedUntil;
  return until && Date.parse(until) - Date.now() > GRANT_MS.once ? formatTime(until) : undefined;
});
const checked = computed(() => (policy.value ? checkPolicy(policy.value) : undefined));
/** Wildcard actions in the policy: Allow lets them through, Deny tells the agent to name each action. */
const wildcards = computed(() => (checked.value?.ok ? checked.value.policy.wildcardActions : []));
/** The new policy replaces the live grant's instead of adding to it: the two together don't fit. */
const replaces = computed(() => {
  const c = checked.value;
  const g = granted.value ? checkPolicy(granted.value) : undefined;
  return Boolean(c?.ok && g?.ok && !mergePolicies(g.policy, c.policy));
});
const showGranted = ref(false);
/** A policy without wildcard actions can be remembered, in the vault: there has to be one. */
const canRemember = computed(() => Boolean(checked.value?.ok && !wildcards.value.length && props.store.state.value?.vault.status !== "none"));
const remember = ref(false);
/** Remember needs the vault too, when it's locked. */
const showUnlock = computed(() => needsUnlock.value || (remember.value && props.store.state.value?.vault.status === "locked"));
watch(remember, async (on) => {
  if (!on || needsUnlock.value) return;
  await nextTick();
  input.value?.focus();
});
/** When an "Until session ends" grant would end, for the button's tooltip. */
const sessionEnd = computed(() => {
  const until = props.prompt?.session?.until;
  return until && Date.parse(until) - Date.now() < GRANT_MS.session ? `Ends ${formatTime(until)}` : "Ends with the session, after 12 hours at most";
});
const vault = useVaultUnlock(props.store);
const blocked = computed(() => busy.value || (showUnlock.value && (!password.value || Boolean(vault.keyProblem))));

const needsUnlock = ref(false);
const password = ref("");
const input = ref<InstanceType<typeof PasswordInput>>();
const primaryButton = ref<InstanceType<typeof Button>>();
const menuOpen = ref(false);
const buttons = computed(() => grantButtons(props.prompt?.grantedAs ?? props.store.state.value?.settings.agentDefaultGrant ?? "hour", Boolean(props.prompt?.session)));
const primary = computed(() => buttons.value.at(-1)!);

// Enter gives the primary answer. The Mac app's WebKit can leave a button without focus, so Enter is caught here
// too. A focused button, link or field handles its own Enter (the password field submits its form).
useEventListener(window, "keydown", (e: KeyboardEvent) => {
  // With the menu open, Enter belongs to the menu.
  if (!open.value || menuOpen.value || e.key !== "Enter") return;
  // A held Enter must not answer the next queued request before it is read.
  if (e.repeat) return e.preventDefault();
  if (e.defaultPrevented || (e.target as Element | null)?.closest?.("button, a, input, textarea")) return;
  e.preventDefault();
  void allow(primary.value);
});

/** The menu is outside the footer's Space guard, and a held Enter must not pick from it either. */
function guardMenuKey(e: KeyboardEvent) {
  if (e.key !== " " && !(e.key === "Enter" && e.repeat)) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Focus the password, or the primary answer, so Enter gives that answer when the dialog comes to the front. */
function focusDefault(e?: Event) {
  e?.preventDefault();
  if (showUnlock.value) input.value?.focus();
  else primaryButton.value?.$el.focus();
}

watch(
  () => (open.value ? props.prompt?.id : undefined),
  async (id) => {
    password.value = "";
    vault.reset();
    error.value = undefined;
    showGranted.value = false;
    remember.value = false;
    menuOpen.value = false;
    needsUnlock.value = Boolean(id) && unlockNeeded();
    if (!id) return;
    await nextTick();
    focusDefault();
  },
  { immediate: true },
);

function allow(grant: AgentGrant) {
  const p = props.prompt;
  if (!p || blocked.value) return;
  return run(async () => {
    // Unlock first: a wrong password grants nothing. The vault may have been unlocked meanwhile.
    if (showUnlock.value && props.store.state.value?.vault.status === "locked") {
      const u = await vault.unlock(password.value);
      if (!u.ok) {
        if (u.code !== "key_needed") error.value = u.message;
        input.value?.focus();
        return;
      }
    }
    password.value = "";
    const r = await props.store.answerAgentPrompt(p.id, grant, remember.value && canRemember.value);
    if (!r.ok) error.value = r.message;
  });
}
</script>

<template>
  <Modal
    :open="open"
    :title="`${caller} wants to use ${label}`"
    :class="cn('[&>footer]:flex-wrap [&>header]:border-b-0 [&>header]:pb-0', policy ? 'w-[min(560px,calc(100vw-32px))]' : 'w-[min(460px,calc(100vw-32px))]')"
    data-testid="agent-dialog"
    @update:open="(o) => !o && emit('cancel')"
    @open-auto-focus="focusDefault"
    @interact-outside="(e: Event) => e.preventDefault()"
  >
    <template #subtitle>
      <div class="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
        <span v-if="colour" aria-hidden="true" class="size-2 shrink-0 rounded-full" :style="{ background: colourOf(colour).hex }" />
        <span v-if="account" class="truncate font-medium text-foreground">{{ account }}</span>
        <span v-if="label !== prompt?.profile" class="truncate font-mono text-xs">{{ prompt?.profile }}</span>
        <span v-if="profile" class="shrink-0" data-testid="kind-badge">{{ KIND_LABEL[profile.kind] }}</span>
        <template v-if="prompt?.sessionName">
          <span aria-hidden="true">·</span>
          <span class="selectable min-w-0 flex-1 truncate" :title="prompt.sessionName" data-testid="agent-session-name">{{ prompt.sessionName }}</span>
        </template>
      </div>
    </template>
    <div class="space-y-4">
      <section class="space-y-1">
        <h3 :class="LABEL">Reason</h3>
        <p :class="cn('selectable text-[13px] leading-relaxed break-words', prompt?.reason ? 'text-foreground/85' : 'text-muted-foreground')" data-testid="agent-reason">
          {{ prompt?.reason || `${caller} didn't say why.` }}
        </p>
      </section>
      <section v-if="policy && prompt" class="space-y-2" data-testid="agent-policy-section">
        <AgentPolicyView :store="store" :policy="policy" :copy-id="prompt.id">
          <template #label
            ><h3 :class="LABEL">
              {{ granted ? "New permissions" : "Permissions" }}
            </h3></template
          >
        </AgentPolicyView>
        <p v-if="wildcards.length" class="text-xs text-muted-foreground" data-testid="agent-wildcards">
          Wildcard actions can allow more than the task needs. Deny tells {{ caller }} to name each action.
        </p>
        <p v-if="replaces" class="text-xs text-muted-foreground" data-testid="agent-policy-replaces">
          With what it has now this is too long for AWS, so this replaces it.
        </p>
      </section>
      <p v-else-if="granted" class="flex items-start gap-1.5 text-[13px] text-amber-700 dark:text-amber-400" data-testid="agent-policy-whole">
        <TriangleAlert class="mt-0.5 size-4 shrink-0" />
        It wants the whole profile, not just what you allowed before.
      </p>

      <AgentPolicyView v-if="granted && prompt" :store="store" :policy="granted" :copy-id="`${prompt.id}:granted`" :folded="!showGranted">
        <template #label>
          <button
            type="button"
            class="-ml-0.5 flex cursor-default items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            :aria-expanded="showGranted"
            data-testid="agent-policy-granted-toggle"
            @click="showGranted = !showGranted"
          >
            <ChevronRight :class="cn('size-3.5 transition-transform', showGranted && 'rotate-90')" />
            Already allowed
          </button>
        </template>
      </AgentPolicyView>

      <p v-if="lastsUntil" class="text-xs text-muted-foreground" data-testid="agent-lasts-until">
        What you allow now lasts until at least {{ lastsUntil }}, when its current access ends.
      </p>
    </div>
    <template #footer>
      <div v-if="showUnlock || error" class="mb-1 w-full space-y-3">
        <form v-if="showUnlock" @submit.prevent="allow(primary)">
          <label class="block">
            <span :class="LABEL">Vault password</span>
            <PasswordInput
              ref="input"
              v-model="password"
              class="mt-1.5"
              autocomplete="current-password"
              :aria-invalid="Boolean(error)"
              data-testid="agent-password"
            />
          </label>
          <VaultKeyField v-if="vault.keyNeeded" v-model="vault.vaultKey" class="mt-3" :problem="vault.vaultKey ? vault.keyProblem : undefined" />
          <button type="submit" class="hidden" />
        </form>
        <ErrorNote v-if="error" data-testid="agent-error">{{ error }}</ErrorNote>
      </div>
      <div v-if="canRemember" class="flex items-center gap-2" data-testid="agent-remember-section">
        <label class="flex items-center gap-2 text-[13px]">
          <Checkbox v-model="remember" data-testid="agent-remember" />
          Remember
        </label>
        <InfoTip :text="`Next time ${caller} asks for this policy or less on this profile, it gets access with no prompt. Other agents still ask.`" />
      </div>
      <!-- The dialog takes focus while the user types elsewhere: a Space must not answer it. Both events, as a button clicks on keyup. -->
      <div class="ml-auto flex gap-3" @keydown.space.prevent @keyup.space.prevent>
        <Button variant="outline" data-testid="agent-deny" @click="emit('cancel')">Deny</Button>
        <div class="flex rounded-md ring-2 ring-ring ring-offset-2 ring-offset-background">
          <Button
            ref="primaryButton"
            class="rounded-r-none focus-visible:ring-0"
            :disabled="blocked"
            :title="primary === 'session' ? sessionEnd : undefined"
            :data-testid="`agent-allow-${primary}`"
            @click="allow(primary)"
          >
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            {{ GRANT_LABEL[primary] }}
          </Button>
          <DropdownMenuRoot v-model:open="menuOpen" :modal="false">
            <DropdownMenuTrigger as-child>
              <Button class="rounded-l-none border-l border-primary-foreground/20 px-1.5" :disabled="blocked" aria-label="Allow for another time" data-testid="agent-allow-more">
                <ChevronDown class="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuPortal>
              <DropdownMenuContent align="end" side="top" :side-offset="8" :class="cn(menuClass, 'min-w-40')" @close-auto-focus="focusDefault" @keydown.capture="guardMenuKey">
                <DropdownMenuItem
                  v-for="g in buttons.slice(0, -1)"
                  :key="g"
                  :class="menuItemClass"
                  :title="g === 'session' ? sessionEnd : undefined"
                  :data-testid="`agent-allow-${g}`"
                  @select="allow(g)"
                >
                  {{ GRANT_LABEL[g] }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenuPortal>
          </DropdownMenuRoot>
        </div>
      </div>
    </template>
  </Modal>
</template>
