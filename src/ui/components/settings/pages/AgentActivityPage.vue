<script setup lang="ts">
// Opening the page folds every group without a running grant. `focus`: a line to scroll to, open and highlight.
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { grantLeft, groupActivity, lineGrant, type AgentActivityGroup, type AgentGrantEntry, type AgentRequestEntry, type GrantTime } from "../../../../shared/agents";
import type { AppStore } from "../../../composables/useAppState";
import { cn, formatRemaining, formatTime, plural } from "@/lib/utils";
import { useNow } from "../../../composables/useNow";
import { useToggleSet } from "../../../composables/useToggleSet";
import SettingsSection from "../SettingsSection.vue";
import AgentBlockedLine from "../AgentBlockedLine.vue";
import AgentEditLine from "../AgentEditLine.vue";
import AgentRequestLine from "../AgentRequestLine.vue";
import AgentSessionLine from "../AgentSessionLine.vue";

const props = defineProps<{ store: AppStore; focus?: string }>();
const requests = computed(() => props.store.state.value!.agents.requests);
const blocked = computed(() => props.store.state.value!.agents.blocked);
const edits = computed(() => props.store.state.value!.agents.edits);
const now = useNow();
const grants = computed(() => props.store.state.value!.agents.grants);
/** `left`: for the row, while it runs. `text`: for the open line, with the grant's end and last use. */
function grantState(r: AgentRequestEntry): GrantTime | undefined {
  const state = lineGrant(r, grants.value, now.value);
  if (!state) return undefined;
  const used = (g?: AgentGrantEntry) => (g?.usedAt ? ` · last used ${formatTime(g.usedAt)}` : "");
  if (state.running) {
    const g = state.running;
    return { left: `${formatRemaining(grantLeft(g, now.value))} left`, text: `Ends ${formatTime(g.until)}${used(g)}` };
  }
  return { text: `${state.early ? "Ended early" : `Ended ${formatTime(state.until)}`}${used(state.grant)}` };
}
const times = computed(() => new Map(requests.value.map((r) => [r.id, grantState(r)])));
const groups = computed(() => groupActivity(requests.value, blocked.value, edits.value));

const title = (g: AgentActivityGroup) => g.sessionName ?? g.agentSession?.slice(0, 8) ?? "no session ID";
function summary(g: AgentActivityGroup) {
  const asked = g.lines.flatMap((l) => (l.kind === "request" ? [l.r] : []));
  const blocks = g.lines.filter((l) => l.kind === "block").length;
  const changes = g.lines.filter((l) => l.kind === "edit").length;
  const profiles = [...new Set(asked.map((r) => r.profile))];
  return [asked.length && plural(asked.length, "request", "requests"), changes && plural(changes, "change", "changes"), blocks && `${blocks} blocked`, profiles.join(", ")]
    .filter(Boolean)
    .join(" · ");
}
const live = (g: AgentActivityGroup) => g.lines.map((l) => (l.kind === "request" ? times.value.get(l.r.id)?.left : undefined)).find(Boolean);

const { isOpen, open, toggle } = useToggleSet();
const { isOpen: isFolded, open: fold, toggle: toggleFold } = useToggleSet();
// Once, as the page opens: a group doesn't fold under the reader when its grant ends.
for (const g of groups.value) if (!live(g)) fold(g.key);

const lineEls = new Map<string, HTMLElement>();
const flash = ref<string>();
async function showFocus() {
  if (!props.focus) return;
  await nextTick();
  const r = requests.value.find((x) => x.id === props.focus);
  if (r) open(r.id);
  const g = groups.value.find((x) => x.lines.some((l) => l.kind === "request" && l.r.id === props.focus));
  if (g && isFolded(g.key)) toggleFold(g.key);
  await nextTick();
  lineEls.get(props.focus)?.scrollIntoView({ block: "center" });
  flash.value = props.focus;
  setTimeout(() => flash.value === props.focus && (flash.value = undefined), 1600);
}
onMounted(showFocus);
watch(() => props.focus, showFocus);
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Agent sessions">
      <p v-if="!groups.length" class="px-4 py-3 text-[13px] text-muted-foreground" data-testid="agents-requests-empty">
        No agent has asked, changed anything or been blocked yet.
      </p>
      <div v-for="g in groups" :key="g.key" data-testid="agents-group">
        <button
          type="button"
          :aria-expanded="!isFolded(g.key)"
          class="flex w-full cursor-default items-center gap-3 px-4 py-2.5 text-left hover:bg-muted/40"
          data-testid="agents-group-toggle"
          @click="toggleFold(g.key)"
        >
          <ChevronRight :class="cn('-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform', !isFolded(g.key) && 'rotate-90')" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-[13px]">
              <span class="font-medium">{{ g.caller }}</span>
              <span class="text-muted-foreground"> · </span>
              <span
                :class="cn(!g.sessionName && 'text-muted-foreground', !g.sessionName && g.agentSession && 'font-mono text-[12.5px]')"
                :title="g.agentSession ? `Agent session ID ${g.agentSession}` : 'The agent gave no session ID'"
                data-testid="agents-group-title"
                >{{ title(g) }}</span
              >
            </p>
            <p class="truncate text-xs text-muted-foreground" data-testid="agents-group-summary">
              {{ summary(g) }}
            </p>
          </div>
          <span
            v-if="isFolded(g.key) && live(g)"
            class="flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-emerald-700 tabular-nums dark:text-emerald-300"
            data-testid="agents-group-live"
          >
            <span class="size-1.5 rounded-full bg-emerald-500" />{{ live(g) }}
          </span>
          <span class="min-w-16 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{{ formatTime(g.at) }}</span>
        </button>
        <div
          v-if="g.agentSession && !isFolded(g.key)"
          class="-mt-1.5 flex items-center gap-1.5 pr-4 pb-1 pl-[38px] text-xs text-muted-foreground [&_p]:text-[11.5px]"
          title="The agent's chat ID. CloudTrail shows it in the scoped credentials' description."
        >
          <span class="shrink-0">Agent session ID</span>
          <AgentSessionLine :store="store" :id="g.agentSession" data-testid="agents-group-session" />
        </div>
        <div v-if="!isFolded(g.key)" class="mr-4 mb-2.5 ml-[38px] border-l" data-testid="agents-group-lines">
          <template v-for="l in g.lines" :key="l.kind === 'request' ? l.r.id : l.kind === 'block' ? l.b.id : l.e.id">
            <AgentBlockedLine v-if="l.kind === 'block'" :store="store" :b="l.b" />
            <AgentEditLine v-else-if="l.kind === 'edit'" :e="l.e" />
            <div
              v-else
              :ref="(el) => (el ? lineEls.set(l.r.id, el as HTMLElement) : lineEls.delete(l.r.id))"
              :class="cn('transition-colors duration-700', flash === l.r.id && 'bg-muted')"
              :data-focused="flash === l.r.id || undefined"
              data-testid="agents-request"
            >
              <AgentRequestLine :store="store" :r="l.r" :time="times.get(l.r.id)" :open="isOpen(l.r.id)" @toggle="toggle(l.r.id)" />
            </div>
          </template>
        </div>
      </div>
      <template v-if="groups.length" #note
        >The last 100 requests, 100 changes and 100 blocks, until the app quits. The same request again right after counts up (2×).</template
      >
    </SettingsSection>
  </div>
</template>
