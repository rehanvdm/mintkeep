<script setup lang="ts">
// Remembered approvals let requests through with no prompt, so the user checks every 30 days that they are still
// needed.
import { computed } from "vue";
import { ShieldCheck } from "lucide-vue-next";
import type { RememberedApproval } from "../../../shared/agentSecurity";
import { plural } from "@/lib/utils";
import Button from "../ui/Button.vue";

const props = defineProps<{ remembered: RememberedApproval[] }>();
const emit = defineEmits<{ review: []; keep: [] }>();

const agents = computed(() => new Set(props.remembered.map((r) => r.caller)).size);
</script>

<template>
  <div class="flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[13px]" data-testid="remembered-notice">
    <ShieldCheck class="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    <div class="min-w-0 flex-1">
      <p class="font-medium">Check what agents can use with no prompt</p>
      <p class="truncate text-[12px] text-muted-foreground">
        {{ plural(remembered.length, "remembered policy", "remembered policies") }} for {{ plural(agents, "agent", "agents") }}. Forget the ones you no longer need.
      </p>
    </div>
    <Button size="sm" variant="ghost" data-testid="remembered-keep" @click="emit('keep')">Still needed</Button>
    <Button size="sm" variant="outline" data-testid="remembered-review" @click="emit('review')">Review</Button>
  </div>
</template>
