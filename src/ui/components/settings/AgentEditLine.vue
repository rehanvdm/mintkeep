<script setup lang="ts">
import type { AgentEditEntry } from "../../../shared/agents";
import { TONE } from "@/lib/tones";
import { cn, formatTime } from "@/lib/utils";
import Badge from "../ui/Badge.vue";

defineProps<{ e: AgentEditEntry }>();

const RESULT: Record<AgentEditEntry["result"], { label: string; tone: string }> = {
  done: { label: "Changed", tone: TONE.ok },
  failed: { label: "Failed", tone: TONE.wait },
  refused: { label: "Refused", tone: TONE.no },
};
</script>

<template>
  <div class="flex w-full items-center gap-3 py-2 pl-[34px]" data-testid="agents-edit">
    <div class="min-w-0 flex-1">
      <p class="truncate text-[13px]" :title="e.what" data-testid="agents-edit-what">{{ e.what }}</p>
      <p class="truncate text-xs text-muted-foreground" :title="e.note ?? e.userRequest" data-testid="agents-edit-detail">
        {{ e.note ?? `“${e.userRequest}”` }}
      </p>
    </div>
    <Badge :class="cn('font-normal', RESULT[e.result].tone)" data-testid="agents-edit-result">{{ RESULT[e.result].label }}</Badge>
    <span class="min-w-16 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{{ formatTime(e.at) }}</span>
  </div>
</template>
