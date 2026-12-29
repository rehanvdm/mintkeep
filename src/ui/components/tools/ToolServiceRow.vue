<script setup lang="ts">
// One login: who it is, and what agents and the user may do with it.
import { computed, ref } from "vue";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from "reka-ui";
import { Ellipsis, KeyRound, TriangleAlert, Unplug, X } from "lucide-vue-next";
import { SERVICES, toolCommand, toolRule, toolRuleOptions, type ServiceId, type ToolCaller, type ToolRule, type ToolsState } from "../../../shared/tools";
import type { AppStore } from "../../composables/useAppState";
import { TONE } from "@/lib/tones";
import { cn, formatRemaining } from "@/lib/utils";
import { useAttempt } from "../settings/useAttempt";
import Button from "../ui/Button.vue";
import CopyLine from "../ui/CopyLine.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import NativeSelect from "../ui/NativeSelect.vue";
import { menuClass, menuItemClass } from "../ui/menu";
import { SERVICE_ICON } from "./icons";

const props = defineProps<{ store: AppStore; tools: ToolsState; id: ServiceId; now: number }>();
const emit = defineEmits<{ connect: []; disconnect: [] }>();

const service = computed(() => SERVICES[props.id]);
const login = computed(() => props.tools.logins[props.id]);
const native = computed(() => Boolean(login.value) && props.tools.nativeLogins.includes(props.id));
const grants = computed(() => props.tools.grants.filter((g) => g.service === props.id && Date.parse(g.until) > props.now));

/** Before the first unlock of a run, the rules aren't known. */
const security = computed(() => props.store.state.value!.agents.security);
const { error, attempt, reverted } = useAttempt();
const showNative = ref(false);
const setRule = (caller: ToolCaller, rule: ToolRule) => void attempt(props.store.changeAgentSecurity({ kind: "tool", service: props.id, caller, rule }));
const RULES: { caller: ToolCaller; label: string }[] = [
  { caller: "agents", label: "Agents" },
  { caller: "you", label: "You" },
];
</script>

<template>
  <div class="px-4 py-3" data-testid="tool-service" :data-service="id" :data-connected="Boolean(login) || undefined">
    <div class="flex items-center gap-3 max-md:flex-wrap">
      <component :is="SERVICE_ICON[id]" class="size-4 shrink-0 text-muted-foreground" />
      <div class="min-w-0 flex-1">
        <p class="flex items-center gap-2 text-[13px]">
          <span class="font-medium">{{ service.name }}</span>
          <span v-if="login" :class="cn('flex min-w-0 items-center gap-1.5 text-xs', login.refused ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground')" data-testid="tool-login">
            <span :class="['size-1.5 shrink-0 rounded-full', login.refused ? 'bg-amber-500' : 'bg-emerald-500']" />
            <span class="truncate">{{ login.who ?? "Connected" }}</span>
          </span>
        </p>
        <p class="mt-0.5 flex gap-3 font-mono text-[12px] text-muted-foreground"><span v-for="t in service.tools" :key="t">{{ toolCommand(t) }}</span></p>
      </div>
      <template v-if="login">
        <div class="flex shrink-0 items-center gap-3 max-md:order-last max-md:w-full max-md:pl-7">
          <label v-for="r in RULES" :key="r.caller" class="flex items-center gap-2 text-xs text-muted-foreground">
            {{ r.label }}
            <NativeSelect
              :key="reverted"
              :model-value="toolRule(security?.tools, id, r.caller)"
              :options="toolRuleOptions(id)"
              class="w-56"
              :aria-label="`${r.label}: rule for ${service.name}`"
              :data-testid="`tool-rule-${r.caller}`"
              @update:model-value="(v) => setRule(r.caller, v)"
            />
          </label>
        </div>
        <DropdownMenuRoot :modal="false">
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="icon" class="size-7 text-muted-foreground" :aria-label="`More for ${service.name}`" data-testid="tool-menu"><Ellipsis class="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent align="end" :side-offset="4" :class="cn(menuClass, 'min-w-44')">
              <DropdownMenuItem :class="menuItemClass" data-testid="tool-change-login" @select="emit('connect')"><KeyRound class="size-3.5 text-muted-foreground" /> Change login…</DropdownMenuItem>
              <DropdownMenuItem :class="menuItemClass" data-testid="tool-disconnect" @select="emit('disconnect')"><Unplug class="size-3.5 text-muted-foreground" /> Remove login…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      </template>
      <Button v-else variant="outline" size="sm" data-testid="tool-connect" @click="emit('connect')">Connect</Button>
    </div>

    <div v-if="grants.length || login?.refused || native || error" class="mt-2 space-y-2 pl-7">
      <div v-if="grants.length" class="flex flex-wrap gap-1.5">
        <span v-for="g in grants" :key="g.id" :class="cn('inline-flex items-center gap-1 rounded-full border py-px pr-0.5 pl-2 text-xs tabular-nums', TONE.ok)" data-testid="tool-grant">
          {{ g.caller ?? "You" }} · no questions for {{ formatRemaining(Date.parse(g.until) - now) }}
          <button
            type="button"
            class="rounded-full p-0.5 hover:bg-emerald-500/20"
            title="End it now. Next time, MintKeep asks again."
            :aria-label="`End the access of ${g.caller ?? 'your commands'} to ${service.name}`"
            data-testid="tool-grant-end"
            @click="store.endToolGrant(g.id)"
          >
            <X class="size-3" />
          </button>
        </span>
      </div>
      <p v-if="login?.refused" class="flex items-center gap-2 text-[13px] text-amber-700 dark:text-amber-300" data-testid="tool-refused">
        <TriangleAlert class="size-3.5 shrink-0" /> {{ service.name }} no longer accepts this login.
        <Button variant="outline" size="sm" class="text-foreground" @click="emit('connect')">Connect again</Button>
      </p>
      <div v-if="native" class="text-xs text-muted-foreground" data-testid="tool-native">
        <p>
          <span class="font-mono">{{ service.native.command }}</span> on this Mac still has its own login, so an agent can go around MintKeep.
          <button type="button" class="rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40" :aria-expanded="showNative" data-testid="tool-native-toggle" @click="showNative = !showNative">
            {{ showNative ? "Hide" : "Remove it" }}
          </button>
        </p>
        <CopyLine v-if="showNative" class="mt-1.5 max-w-md text-foreground" :store="store" :text="service.native.logout" what="the command" />
      </div>
      <ErrorNote v-if="error" data-testid="tool-error">{{ error }}</ErrorNote>
    </div>
  </div>
</template>
