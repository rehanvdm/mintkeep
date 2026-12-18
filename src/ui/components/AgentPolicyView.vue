<script setup lang="ts">
// Allow is implied: only Deny gets a badge. Copy goes by id, so the app copies its own text.
import { computed, ref } from "vue";
import { Braces, Copy } from "lucide-vue-next";
import { checkPolicy, hasWildcard, type PolicyStatement } from "../../shared/agentPolicy";
import type { AppStore } from "../composables/useAppState";
import { TONE } from "@/lib/tones";
import { cn } from "@/lib/utils";
import Badge from "./ui/Badge.vue";
import Button from "./ui/Button.vue";

const props = defineProps<{
  store: AppStore;
  /** Minified. */
  policy: string;
  /** The prompt's or Requests line's id. */
  copyId: string;
  compact?: boolean;
  /** Shows only the label row. */
  folded?: boolean;
}>();

const checked = computed(() => checkPolicy(props.policy));
const statements = computed<PolicyStatement[]>(() => (checked.value.ok ? checked.value.policy.statements : []));
const json = computed(() => {
  try {
    return JSON.stringify(JSON.parse(props.policy), null, 2);
  } catch {
    return props.policy;
  }
});
const showJson = ref(false);
const AMBER = "text-amber-700 dark:text-amber-300";
const wild = (s: PolicyStatement, r: string) => s.effect === "Allow" && hasWildcard(r);

/** `{"StringEquals": {"aws:RequestedRegion": "eu-west-1"}}` → "StringEquals aws:RequestedRegion = eu-west-1". */
function conditionLines(c: PolicyStatement["condition"]): string[] {
  return Object.entries(c ?? {}).flatMap(([op, keys]) =>
    Object.entries(keys).map(([k, v]) => `${op} ${k} = ${Array.isArray(v) ? v.join(", ") : String(v)}`),
  );
}
</script>

<template>
  <div class="space-y-1.5" data-testid="agent-policy">
    <div class="flex h-6 items-center gap-1">
      <div class="min-w-0 flex-1"><slot name="label" /></div>
      <template v-if="!folded">
        <Button
          variant="ghost"
          size="icon"
          :class="cn('size-6', showJson ? 'bg-accent text-foreground' : 'text-muted-foreground')"
          :aria-pressed="showJson"
          title="Show the JSON"
          aria-label="Show the JSON"
          data-testid="agent-policy-json-toggle"
          @click="showJson = !showJson"
        >
          <Braces class="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          class="-mr-1 size-6 text-muted-foreground"
          title="Copy the policy"
          aria-label="Copy the policy"
          data-testid="agent-policy-copy"
          @click="store.copyAgentPolicy(copyId)"
        >
          <Copy class="size-3.5" />
        </Button>
      </template>
    </div>
    <div v-if="!folded" class="overflow-hidden rounded-lg border">
      <pre
        v-if="showJson"
        :class="cn('selectable overflow-auto px-3 py-2 font-mono text-[11.5px] leading-[1.55]', compact ? 'max-h-40' : 'max-h-64')"
        data-testid="agent-policy-json"
        >{{ json }}</pre>
      <ol v-else :class="cn('divide-y overflow-auto', compact ? 'max-h-40' : 'max-h-64')">
        <li v-for="(s, i) in statements" :key="i" class="space-y-1 px-3 py-2" data-testid="agent-policy-statement">
          <ul class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
            <li v-if="s.effect !== 'Allow'">
              <Badge :class="cn('font-normal', TONE.no)">Deny</Badge>
            </li>
            <li v-if="s.notAction" class="text-xs text-muted-foreground">All but</li>
            <li
              v-for="(a, j) in s.actions"
              :key="j"
              :class="cn('selectable font-mono text-[11.5px] break-all', wild(s, a) && AMBER)"
              :data-wildcard="wild(s, a) || undefined"
              data-testid="agent-policy-action"
            >
              {{ a }}
            </li>
          </ul>
          <div class="flex gap-1.5 text-xs">
            <span class="shrink-0 text-muted-foreground">{{ s.notResource ? "not on" : "on" }}</span>
            <ul class="min-w-0 space-y-0.5">
              <li
                v-for="(r, j) in s.resources"
                :key="j"
                :class="
                  cn(
                    r === '*' ? 'text-muted-foreground' : 'selectable font-mono text-[11.5px] break-all',
                    wild(s, r) && AMBER,
                  )
                "
                :data-wildcard="wild(s, r) || undefined"
                data-testid="agent-policy-resource"
              >
                {{ r === "*" ? "any resource" : r }}
              </li>
            </ul>
          </div>
          <div v-if="s.condition" class="flex gap-1.5 text-xs">
            <span class="shrink-0 text-muted-foreground">only if</span>
            <ul class="min-w-0 space-y-0.5">
              <li v-for="(c, j) in conditionLines(s.condition)" :key="j" class="selectable font-mono text-[11.5px] break-all">
                {{ c }}
              </li>
            </ul>
          </div>
        </li>
      </ol>
    </div>
  </div>
</template>
