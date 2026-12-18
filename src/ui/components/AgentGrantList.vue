<script setup lang="ts">
// Mounted only while open. A grant that runs out meanwhile stays as "ended" until the list is closed.
import { computed, ref, watch } from "vue";
import { X } from "lucide-vue-next";
import { GRANT_ENDING_MS, grantLeft, type AgentGrantEntry } from "../../shared/agents";
import { TONE } from "@/lib/tones";
import { cn, formatRemaining, formatTime } from "@/lib/utils";
import Badge from "./ui/Badge.vue";
import Button from "./ui/Button.vue";

const props = defineProps<{ grants: AgentGrantEntry[]; now: number; profile: string }>();
/** `empty`: the last line was ended, so the row folds the list. */
const emit = defineEmits<{ end: [caller: string, chat: string | undefined]; details: [requestId: string | undefined]; empty: [] }>();

const lineKey = (g: AgentGrantEntry) => `${g.caller}\n${g.chat ?? ""}`;
const isLive = (g: AgentGrantEntry) => grantLeft(g, props.now) > 0;
const shown = ref(new Map<string, AgentGrantEntry>());
watch(
  () => props.grants,
  (gs) => {
    const next = new Map(shown.value);
    for (const g of gs) if (isLive(g)) next.set(lineKey(g), g);
    shown.value = next;
  },
  { immediate: true },
);
const lines = computed(() =>
  [...shown.value.values()]
    .map((g) => {
      const current = props.grants.find((x) => lineKey(x) === lineKey(g));
      return { g, live: Boolean(current && isLive(current)), left: grantLeft(g, props.now) };
    })
    .sort((a, b) => Number(b.live) - Number(a.live) || b.left - a.left),
);

function end(g: AgentGrantEntry) {
  const next = new Map(shown.value);
  next.delete(lineKey(g));
  shown.value = next;
  emit("end", g.caller, g.chat);
  if (!next.size) emit("empty");
}
</script>

<template>
  <div class="mt-1 mb-1.5 overflow-hidden rounded-md border bg-background/60" data-testid="agent-grants">
    <div
      v-for="{ g, live, left } in lines"
      :key="lineKey(g)"
      :class="cn('flex h-8 items-center gap-2 pr-1 pl-3 [&:not(:last-child)]:border-b', !live && 'text-muted-foreground')"
      data-testid="agent-grant"
      :data-caller="g.caller"
      :data-chat="g.chat"
      :data-ended="!live || undefined"
    >
      <button
        type="button"
        class="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] hover:underline-offset-2 [&:hover>span:first-child]:underline"
        :title="`${g.caller}${g.sessionName ? ` · ${g.sessionName}` : ''}${g.chat ? ` (chat ${g.chat.slice(0, 8)})` : ''}${g.reason ? `: “${g.reason}”` : ''}. Allowed at ${formatTime(g.at)}, until ${formatTime(g.until)}. Click for details in Settings → Agents → Activity.`"
        data-testid="agent-grant-details"
        @click="emit('details', g.requestId)"
      >
        <span class="shrink-0 font-medium">{{ g.caller }}</span>
        <span v-if="g.sessionName" class="max-w-[40%] shrink-0 truncate" data-testid="agent-grant-session">{{ g.sessionName }}</span>
        <span class="truncate text-muted-foreground">{{ g.reason ? `“${g.reason}”` : "didn't say why" }}</span>
      </button>
      <Badge
        :class="
          cn(
            'shrink-0 font-normal tabular-nums',
            !live ? 'text-muted-foreground' : left < GRANT_ENDING_MS ? TONE.wait : TONE.ok,
          )
        "
        data-testid="agent-grant-left"
        >{{ live ? `${formatRemaining(left)} left` : "ended" }}</Badge
      >
      <Button
        v-if="live"
        variant="ghost"
        size="icon"
        class="size-6 shrink-0 text-muted-foreground hover:text-foreground"
        :title="`End ${g.caller}'s access to ${profile} now. Next time, it asks again`"
        :aria-label="`End ${g.caller}'s access to ${profile}`"
        data-testid="agent-grant-end"
        @click="end(g)"
      >
        <X class="size-3.5" />
      </Button>
      <span v-else class="size-6 shrink-0" aria-hidden="true" />
    </div>
  </div>
</template>
