<script setup lang="ts">
// Those not used for longest come first, so a review starts there.
import { computed } from "vue";
import { ChevronRight } from "lucide-vue-next";
import type { RememberedApproval } from "../../../shared/agentSecurity";
import type { AppStore } from "../../composables/useAppState";
import { useToggleSet } from "../../composables/useToggleSet";
import { cn, formatTime } from "@/lib/utils";
import AgentPolicyView from "../AgentPolicyView.vue";
import Button from "../ui/Button.vue";
import SettingsSection from "./SettingsSection.vue";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ forget: [id: string] }>();

const lastUse = (r: RememberedApproval) => Date.parse(r.usedAt ?? r.at);
const list = computed(() => [...(props.store.state.value?.agents.security?.remembered ?? [])].sort((a, b) => lastUse(a) - lastUse(b)));
const opened = useToggleSet();
/** Today: the time. Before: the date, since these last for months. */
const when = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString() ? formatTime(iso) : new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
</script>

<template>
  <SettingsSection title="Remembered">
    <p v-if="!list.length" class="px-4 py-3 text-[13px] text-muted-foreground" data-testid="agents-remembered-empty">
      Nothing yet. Tick Remember when an agent asks, and its next request for that policy needs no prompt.
    </p>
    <div v-else class="divide-y">
      <div v-for="r in list" :key="r.id" data-testid="agents-remembered">
        <div class="flex items-center gap-3 py-2 pr-4 pl-3">
          <button
            type="button"
            class="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left"
            :aria-expanded="opened.isOpen(r.id)"
            data-testid="agents-remembered-toggle"
            @click="opened.toggle(r.id)"
          >
            <ChevronRight :class="cn('size-3.5 shrink-0 text-muted-foreground transition-transform', opened.isOpen(r.id) && 'rotate-90')" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[13px]">
                <span class="font-mono text-[12.5px]">{{ r.profile }}</span>
                <span class="text-muted-foreground"> · {{ r.caller }}</span>
              </span>
              <span class="block truncate text-xs text-muted-foreground tabular-nums" data-testid="agents-remembered-used">
                {{ r.usedAt ? `Last used ${when(r.usedAt)}` : "No use recorded" }} · remembered {{ when(r.at) }}
              </span>
            </span>
          </button>
          <Button size="sm" variant="outline" data-testid="agents-remembered-forget" @click="emit('forget', r.id)">Forget</Button>
        </div>
        <div v-if="opened.isOpen(r.id)" class="pr-4 pb-3 pl-[34px]">
          <AgentPolicyView :store="store" :policy="r.policy" :copy-id="r.id">
            <template #label><h4 class="text-xs text-muted-foreground">Policy</h4></template>
          </AgentPolicyView>
        </div>
      </div>
    </div>
  </SettingsSection>
</template>
