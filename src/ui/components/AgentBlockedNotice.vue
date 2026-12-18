<script setup lang="ts">
// Shows the newest one. Dismiss hides them all.
import { computed } from "vue";
import { Bot } from "lucide-vue-next";
import type { AgentRequestEntry } from "../../shared/agents";
import { formatTime } from "@/lib/utils";
import Button from "./ui/Button.vue";

const props = defineProps<{ requests: AgentRequestEntry[] }>();
const emit = defineEmits<{ review: [id: string]; dismiss: [ids: string[]] }>();

const newest = computed(() => props.requests[0]!);
const detail = computed(() => {
  const { sessionName, note } = newest.value;
  const more = props.requests.length - 1;
  return [sessionName, note ?? "It ran unattended and needs your yes.", more && `${more} more blocked`].filter(Boolean).join(" · ");
});
</script>

<template>
  <div class="flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[13px]" role="status" data-testid="agent-blocked-notice">
    <Bot class="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    <div class="min-w-0 flex-1">
      <p class="truncate font-medium">{{ newest.caller }} was blocked on {{ newest.profile }} at {{ formatTime(newest.at) }}</p>
      <p class="truncate text-[12px] text-muted-foreground" :title="detail">{{ detail }}</p>
    </div>
    <Button size="sm" variant="ghost" data-testid="agent-blocked-dismiss" @click="emit('dismiss', requests.map((r) => r.id))">Dismiss</Button>
    <Button size="sm" variant="outline" data-testid="agent-blocked-review" @click="emit('review', newest.id)">Review</Button>
  </div>
</template>
