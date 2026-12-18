<script setup lang="ts">
// The row shows it only while a grant is live.
import { computed } from "vue";
import { Bot } from "lucide-vue-next";
import { GRANT_ENDING_MS, grantLeft, type AgentGrantEntry } from "../../shared/agents";
import { cn, formatRemaining, formatTime, plural } from "@/lib/utils";

/** `grants`: live ones only, longest first, at least one. */
const props = defineProps<{ grants: AgentGrantEntry[]; now: number; open: boolean; profile: string }>();
const emit = defineEmits<{ toggle: [] }>();

const longest = computed(() => props.grants[0]!);
const left = computed(() => grantLeft(longest.value, props.now));
const soon = computed(() => left.value < GRANT_ENDING_MS);
const title = computed(() => {
  const g = longest.value;
  const one = props.grants.length === 1;
  // Chats of one agent count as that agent.
  const callers = new Set(props.grants.map((x) => x.caller)).size;
  const who = callers === 1 ? `${g.caller} can` : `${plural(callers, "agent", "agents")} can`;
  const until = `${one ? "until" : "longest until"} ${formatTime(g.until)}`;
  return `${who} use this profile without asking · ${until}. Click to ${props.open ? "hide" : "see"} them.`;
});
</script>

<template>
  <button
    type="button"
    :class="
      cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium tabular-nums transition-shadow hover:ring-1',
        soon
          ? 'bg-amber-500/12 text-amber-700 hover:ring-amber-600/30 dark:bg-amber-400/12 dark:text-amber-300'
          : 'bg-emerald-500/12 text-emerald-700 hover:ring-emerald-600/30 dark:bg-emerald-400/12 dark:text-emerald-300',
        open && 'ring-1',
      )
    "
    :title="title"
    :aria-label="`${open ? 'Hide' : 'Show'} agent access for ${profile}`"
    :aria-expanded="open"
    :data-soon="soon || undefined"
    data-testid="agent-grants-badge"
    @click="emit('toggle')"
  >
    <Bot class="size-3" aria-hidden="true" />
    <span data-testid="agent-grants-count">{{ grants.length }}</span>
    <span class="opacity-60" aria-hidden="true">·</span>
    <span data-testid="agent-grants-left">{{ formatRemaining(left) }}</span>
  </button>
</template>
