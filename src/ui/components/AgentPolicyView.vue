<script setup lang="ts">
// Allow is implied: only Deny gets a badge. Copy goes by id, so the app copies its own text.
import { computed, ref } from "vue";
import { Braces, Copy } from "lucide-vue-next";
import { checkPolicy, hasWildcard, mutatingVerb, type PolicyStatement } from "../../shared/agentPolicy";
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

/** Hangs each line below the actions from them, like a file tree. 9px is half a line. */
const BRANCH =
  "relative leading-[18px] before:absolute before:top-[9px] before:-left-[13px] before:w-2 before:border-t before:border-foreground/30 after:absolute after:top-0 after:-left-[13px] after:h-[9px] after:border-l after:border-foreground/30 not-last:after:h-full";

const servicePrefix = (action: string) => action.slice(0, action.indexOf(":") + 1);

/** The verb is marked when an Allow lets it change something. */
const actionParts = (s: PolicyStatement) =>
  s.actions.map((action) => {
    const service = servicePrefix(action);
    const verb = s.effect === "Allow" ? mutatingVerb(action) : "";
    return { action, service, verb, rest: action.slice(service.length + verb.length) };
  });

/** The ARN up to its account is dim, the resource itself bright; each `*` or `?` is its own part, to mark it. */
function arnParts(arn: string): { text: string; dim: boolean }[] {
  const head = /^(?:[^:]*:){5}/.exec(arn)?.[0] ?? "";
  const cut = (text: string, dim: boolean) => text.split(/([*?]+)/).filter(Boolean).map((x) => ({ text: x, dim }));
  return [...cut(head, true), ...cut(arn.slice(head.length), false)];
}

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
    <div v-if="!folded">
      <pre
        v-if="showJson"
        class="selectable overflow-x-auto rounded-lg border px-3 py-2 font-mono text-[11.5px] leading-[1.55]"
        data-testid="agent-policy-json"
        >{{ json }}</pre>
      <ol v-else class="space-y-3.5">
        <li v-for="(s, i) in statements" :key="i" data-testid="agent-policy-statement">
          <div v-if="s.effect !== 'Allow'" class="mb-1 flex items-center gap-2">
            <Badge :class="cn('font-normal', TONE.no)">Deny</Badge>
            <span v-if="s.notAction" class="text-xs text-muted-foreground">All but</span>
          </div>
          <ul class="font-mono text-[12.5px] leading-[21px]">
            <li
              v-for="(a, j) in actionParts(s)"
              :key="j"
              :class="
                cn(
                  'selectable font-semibold wrap-anywhere',
                  j > 0 && a.service !== servicePrefix(s.actions[j - 1]!) && 'mt-2',
                  wild(s, a.action) && AMBER,
                )
              "
              :data-wildcard="wild(s, a.action) || undefined"
              data-testid="agent-policy-action"
            >
              <span class="font-normal text-muted-foreground">{{ a.service }}</span
              ><span v-if="a.verb" :class="AMBER" data-testid="agent-policy-verb">{{ a.verb }}</span
              >{{ a.rest }}
            </li>
          </ul>
          <ul class="pl-4 text-xs">
            <li v-for="(r, j) in s.resources" :key="j" :class="BRANCH" :data-wildcard="wild(s, r) || undefined" data-testid="agent-policy-resource">
              <span v-if="s.notResource" class="text-muted-foreground">not on&nbsp;</span>
              <span v-if="r === '*'" :class="cn('text-muted-foreground', wild(s, r) && AMBER)">any resource</span>
              <span v-else class="selectable font-mono text-[11.5px] wrap-anywhere">
                <span v-for="(x, k) in arnParts(r)" :key="k" :class="cn(x.dim && 'text-muted-foreground', wild(s, x.text) && AMBER)">{{ x.text }}</span>
              </span>
            </li>
            <li v-for="(c, j) in conditionLines(s.condition)" :key="`if-${j}`" :class="BRANCH">
              <span class="text-muted-foreground">only if&nbsp;</span>
              <span class="selectable font-mono text-[11.5px] wrap-anywhere">{{ c }}</span>
            </li>
          </ul>
        </li>
      </ol>
    </div>
  </div>
</template>
