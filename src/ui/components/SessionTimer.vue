<script setup lang="ts">
// The tooltip adds the SSO sign-in's own time left, which can end sooner or later than the credentials.
import { computed } from "vue";
import type { SsoLoginState } from "../../shared/types";
import { formatRemaining, formatTime } from "@/lib/utils";
import { useNow } from "../composables/useNow";

const props = defineProps<{ expiresAt: string; sso?: { name: string; login: SsoLoginState } }>();
const now = useNow();

const left = computed(() => Date.parse(props.expiresAt) - now.value);
const soon = computed(() => left.value < 10 * 60_000);
const title = computed(() => {
  const lines = [`AWS session: ${formatRemaining(left.value)} left (until ${formatTime(props.expiresAt)})`];
  const s = props.sso;
  if (s) {
    lines.push(
      s.login.status === "signed-out"
        ? `SSO sign-in “${s.name}”: signed out`
        : s.login.expiresAt
          ? `SSO sign-in “${s.name}”: ${formatRemaining(Date.parse(s.login.expiresAt) - now.value)} left (until ${formatTime(s.login.expiresAt)})`
          : `SSO sign-in “${s.name}”: signed in, renews automatically`,
    );
  }
  return lines.join("\n");
});
</script>

<template>
  <span
    v-if="left > 0"
    :class="[
      'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium tabular-nums',
      soon
        ? 'bg-amber-500/12 text-amber-700 dark:bg-amber-400/12 dark:text-amber-300'
        : 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/12 dark:text-emerald-300',
    ]"
    :title="title"
    :data-soon="soon || undefined"
    data-testid="session-timer"
  >
    <span class="size-1.5 rounded-full bg-current" aria-hidden="true" /><span>{{ formatRemaining(left) }}</span>
  </span>
</template>
