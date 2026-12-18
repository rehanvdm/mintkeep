<script setup lang="ts">
import { computed, ref } from "vue";
import { ChevronRight } from "lucide-vue-next";
import type { AgentDecision, AgentRequestEntry, AgentVia, GrantTime } from "../../../shared/agents";
import { checkPolicy } from "../../../shared/agentPolicy";
import { rememberedGaps } from "../../../shared/agentSecurity";
import type { AppStore } from "../../composables/useAppState";
import { TONE } from "@/lib/tones";
import { cn, formatTime } from "@/lib/utils";
import AgentPolicyView from "../AgentPolicyView.vue";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import AgentSessionLine from "./AgentSessionLine.vue";

const props = defineProps<{ store: AppStore; r: AgentRequestEntry; time?: GrantTime; open: boolean }>();
defineEmits<{ toggle: [] }>();

const DECISION: Record<AgentDecision, { label: string; tone: keyof typeof OUTCOME; why: string }> = {
  allowed: { label: "Allowed", tone: "ok", why: "The profile's rule is Allow" },
  granted: { label: "Allowed", tone: "ok", why: "What you allowed earlier covers it" },
  "approved-once": { label: "Allowed for 10 min", tone: "ok", why: "You clicked Allow 10 min" },
  "approved-hour": { label: "Allowed for 1 h", tone: "ok", why: "You clicked Allow 1 hour" },
  "approved-session": { label: "Allowed for the session", tone: "ok", why: "You clicked Until session ends" },
  remembered: { label: "Remembered", tone: "ok", why: "A policy you remembered for this agent covers it" },
  denied: { label: "Denied", tone: "no", why: "The profile's rule is Deny" },
  refused: { label: "Denied", tone: "no", why: "You clicked Deny" },
  timeout: { label: "No answer", tone: "wait", why: "Nobody answered in time" },
  waiting: { label: "Unattended", tone: "wait", why: "The agent ran unattended and needed you, so nobody was asked" },
  opened: { label: "Console opened", tone: "info", why: "The console opened in your browser" },
  failed: { label: "Couldn't scope", tone: "no", why: "The scoped credentials couldn't be made: the reason is below" },
};
/** Only a refusal or no answer stands out. */
const OUTCOME = { ok: "text-muted-foreground", no: "text-red-700 dark:text-red-300", wait: "text-amber-700 dark:text-amber-300", info: "text-muted-foreground" };
const VIA: Record<AgentVia, string> = { request: "asked for access", "aws-cli": "its AWS CLI asked for credentials", console: "opened the console" };

const opens = computed(() => !!(props.r.note || props.time || (props.r.agentSessions?.length ?? 0) > 1 || props.r.reason || props.r.policy));
const what = computed(() => `${props.r.reason ? `“${props.r.reason}”` : VIA[props.r.via]}${props.r.policy ? " · with a policy" : ""}`);

/** A yes can let it through next time: no wildcard actions, and nothing else it waited for (`note`). */
const rememberable = computed(() => {
  if (props.r.decision !== "waiting" || props.r.note || !props.r.policy) return undefined;
  const p = checkPolicy(props.r.policy);
  return p.ok && !p.policy.wildcardActions.length ? p.policy : undefined;
});
const gaps = computed(() => {
  const sec = props.store.state.value?.agents.security;
  return (rememberable.value && sec && rememberedGaps(sec, props.r.profile, props.r.caller, rememberable.value)) ?? [];
});
const places = (arns: string[]) => arns.map((a) => (a === "*" ? "any resource" : a)).join(", ");
const rememberError = ref<string>();
const remembered = ref(false);
async function remember() {
  rememberError.value = undefined;
  const r = await props.store.rememberRequest(props.r.id);
  if (r.ok) remembered.value = true;
  else if (r.code !== "cancelled") rememberError.value = r.message;
}
</script>

<template>
  <button
    type="button"
    :aria-expanded="opens ? open : undefined"
    :disabled="!opens"
    class="flex w-full cursor-default items-center gap-3 rounded-r-md py-2 pl-3 text-left enabled:hover:bg-muted/40"
    data-testid="agents-request-toggle"
    @click="$emit('toggle')"
  >
    <ChevronRight :class="cn('-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90', !opens && 'invisible')" />
    <div class="min-w-0 flex-1">
      <p class="truncate text-[13px]">
        <span class="font-mono text-[12.5px]">{{ r.profile }}</span>
        <span v-if="r.count > 1" class="text-muted-foreground" data-testid="agents-request-count"> · {{ r.count }}×</span>
      </p>
      <p v-if="!open || !r.reason" class="truncate text-xs text-muted-foreground" data-testid="agents-request-what">{{ what }}</p>
    </div>
    <span
      :class="cn('flex shrink-0 items-center gap-1.5 self-start text-xs leading-[19.5px] whitespace-nowrap tabular-nums', time?.left ? 'text-emerald-700 dark:text-emerald-300' : OUTCOME[DECISION[r.decision].tone])"
      :title="DECISION[r.decision].why"
      :data-live="!!time?.left"
      data-testid="agents-request-decision"
    >
      <span v-if="time?.left" class="size-1.5 rounded-full bg-emerald-500" />{{ time?.left ?? DECISION[r.decision].label }}
    </span>
    <span class="min-w-16 shrink-0 self-start text-right text-xs leading-[19.5px] whitespace-nowrap text-muted-foreground tabular-nums" :title="`Asked at ${formatTime(r.at)}`">{{ formatTime(r.at) }}</span>
  </button>
  <div v-if="open" class="space-y-3 pb-3 pl-[34px]" data-testid="agents-request-full">
    <p v-if="r.note" :class="cn('selectable rounded-md border px-3 py-2 text-xs leading-[1.55] break-words', r.decision === 'waiting' ? TONE.wait : TONE.no)" data-testid="agents-request-note">{{ r.note }}</p>
    <div v-if="rememberable" class="space-y-2" data-testid="agents-request-remember">
      <p class="text-[12.5px] text-muted-foreground">
        <template v-if="remembered">Remembered. The next request for this policy goes through without a prompt.</template>
        <template v-else>Nobody was asked. Approve it to let {{ r.caller }}'s next request for this policy through without a prompt.</template>
      </p>
      <div v-if="gaps.length" class="space-y-1.5 rounded-lg border px-3 py-2" data-testid="agents-request-gaps">
        <h4 class="text-xs text-muted-foreground">More than you remembered</h4>
        <ul class="max-h-40 space-y-1.5 overflow-auto text-xs">
          <li v-for="(g, i) in gaps" :key="i" class="selectable break-all">
            <p><span class="font-mono text-[11.5px]">{{ g.action }}</span> on {{ places(g.resources) }}</p>
            <p v-if="g.allowedOn.length" class="text-muted-foreground">You remembered it on {{ places(g.allowedOn) }}</p>
          </li>
        </ul>
      </div>
      <Button v-if="!remembered" size="sm" variant="outline" data-testid="agents-request-remember-button" @click="remember">Approve and remember</Button>
      <ErrorNote v-if="rememberError">{{ rememberError }}</ErrorNote>
    </div>
    <div v-if="time" class="space-y-1">
      <h4 class="text-xs text-muted-foreground">Access</h4>
      <p class="text-[12.5px] tabular-nums" data-testid="agents-request-time">{{ time.text }}</p>
    </div>
    <div v-if="r.agentSessions && r.agentSessions.length > 1" class="space-y-1">
      <h4 class="text-xs text-muted-foreground" title="These chats used the same scoped credentials. CloudTrail shows the group's agent session ID only.">
        Also used by agent session {{ r.agentSessions.length > 2 ? "IDs" : "ID" }}
      </h4>
      <AgentSessionLine v-for="s in r.agentSessions.slice(1)" :key="s" :store="store" :id="s" data-testid="agents-request-session" />
    </div>
    <div v-if="r.reason" class="space-y-1">
      <h4 class="text-xs text-muted-foreground">Reason</h4>
      <p class="selectable max-h-60 overflow-auto text-[12.5px] leading-[1.6] break-words whitespace-pre-wrap" data-testid="agents-request-reason">{{ r.reason }}</p>
    </div>
    <div v-if="r.policy" data-testid="agents-request-policy">
      <AgentPolicyView :store="store" :policy="r.policy" :copy-id="r.id">
        <template #label><h4 class="text-xs text-muted-foreground">Policy</h4></template>
      </AgentPolicyView>
    </div>
  </div>
</template>
