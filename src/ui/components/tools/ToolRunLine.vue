<script setup lang="ts">
import { computed } from "vue";
import { ChevronRight } from "lucide-vue-next";
import type { ToolRequestEntry, ToolRun } from "../../../shared/tools";
import { cn, formatTime, plural, shortHome } from "@/lib/utils";

const props = defineProps<{ run: ToolRun; open: boolean }>();
defineEmits<{ toggle: [] }>();

/** Only a refusal, a question or a failed command stands out. */
const outcome = computed<{ label: string; tone: string; dot?: string }>(() => {
  const r = props.run;
  if (r.state === "waiting") return { label: "Waits for you", tone: "text-amber-700 dark:text-amber-300", dot: "bg-amber-500" };
  if (r.state === "running") return { label: "Running", tone: "text-emerald-700 dark:text-emerald-300", dot: "bg-emerald-500" };
  if (r.state === "refused") return { label: "Refused", tone: "text-red-700 dark:text-red-300" };
  if (r.code) return { label: `Exit code ${r.code}`, tone: "text-muted-foreground" };
  return { label: r.approved === "asked" ? "You allowed it" : "Done", tone: "text-muted-foreground" };
});
const DECISION: Record<ToolRequestEntry["decision"], string> = { passed: "", asked: "You allowed it", refused: "Refused" };
const took = computed(() => {
  const ms = props.run.ms;
  return ms === undefined ? undefined : ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`;
});
const facts = computed(() =>
  [shortHome(props.run.folder), took.value, props.run.requests.length ? plural(props.run.requests.length + (props.run.moreRequests ?? 0), "request", "requests") : "No requests"].filter(Boolean).join(" · "),
);
</script>

<template>
  <div data-testid="tool-run" :data-state="run.state">
    <button type="button" :aria-expanded="open" class="flex w-full cursor-default items-baseline gap-3 px-4 py-2 text-left hover:bg-muted/40" data-testid="tool-run-toggle" @click="$emit('toggle')">
      <ChevronRight :class="cn('-ml-1 size-3.5 shrink-0 translate-y-0.5 text-muted-foreground transition-transform', open && 'rotate-90')" />
      <span :class="cn('min-w-0 flex-1 font-mono text-[12.5px]', open ? 'selectable break-words whitespace-pre-wrap' : 'truncate')" :title="open ? undefined : run.command" data-testid="tool-run-command">{{ run.command }}</span>
      <span :class="cn('flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap', outcome.tone)" data-testid="tool-run-outcome">
        <span v-if="outcome.dot" :class="['size-1.5 rounded-full', outcome.dot]" />{{ outcome.label }}
      </span>
      <span class="w-24 shrink-0 truncate text-right text-xs text-muted-foreground" data-testid="tool-run-caller">{{ run.caller ?? "You" }}</span>
      <span class="min-w-16 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{{ formatTime(run.at) }}</span>
    </button>
    <div v-if="open" class="space-y-3 pr-4 pb-3 pl-[34px] text-xs" data-testid="tool-run-full">
      <p v-if="run.why" class="selectable text-red-700 dark:text-red-300" data-testid="tool-run-why">{{ run.why }}</p>
      <p class="text-muted-foreground">{{ facts }}</p>
      <div v-if="run.requests.length" class="space-y-1">
        <h4 class="text-muted-foreground">What it asked the services</h4>
        <ul class="divide-y rounded-md border bg-background/60">
          <li v-for="(q, i) in run.requests" :key="i" class="flex items-baseline gap-3 px-2.5 py-1.5" data-testid="tool-run-request">
            <span class="selectable min-w-0 flex-1 font-mono text-[11.5px] break-all">{{ q.what }}</span>
            <span class="shrink-0 text-muted-foreground max-sm:hidden">{{ q.host }}</span>
            <span v-if="DECISION[q.decision]" :class="['shrink-0', q.decision === 'refused' && 'text-red-700 dark:text-red-300']">{{ DECISION[q.decision] }}</span>
            <span v-if="q.status" :class="['w-7 shrink-0 text-right tabular-nums', q.status >= 400 ? 'text-red-700 dark:text-red-300' : 'text-muted-foreground']">{{ q.status }}</span>
          </li>
          <li v-if="run.moreRequests" class="px-2.5 py-1.5 text-muted-foreground">and {{ run.moreRequests }} more</li>
        </ul>
      </div>
      <div v-if="run.started.length" class="space-y-1">
        <h4 class="text-muted-foreground">Programs it started on this Mac</h4>
        <p v-for="(p, i) in run.started" :key="i" class="selectable font-mono text-[11.5px] break-all">{{ p }}</p>
      </div>
    </div>
  </div>
</template>
