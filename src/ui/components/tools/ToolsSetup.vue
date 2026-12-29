<script setup lang="ts">
// Before the first use: what it does, and one button.
import { computed } from "vue";
import { ArrowRight, Box, LoaderCircle, TriangleAlert } from "lucide-vue-next";
import { SERVICE_IDS, SERVICES, toolCommand, type ToolsState } from "../../../shared/tools";
import type { AppStore } from "../../composables/useAppState";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import LinkButton from "../ui/LinkButton.vue";
import { SERVICE_ICON } from "./icons";

const props = defineProps<{ store: AppStore; tools: ToolsState }>();

const setup = computed(() => props.tools.setup);
const downloading = computed(() => setup.value.status === "downloading");
const mb = (bytes: number) => Math.round(bytes / 1_000_000);
const percent = computed(() => (setup.value.total ? Math.min(100, Math.round(((setup.value.done ?? 0) / setup.value.total) * 100)) : 0));

const STEPS = [
  { title: "You or an agent", text: "Runs gh-mk" },
  { title: "Sandbox", text: "Runs the real gh, without your login" },
  { title: "MintKeep", text: "Checks your rule and adds the login" },
  { title: "GitHub", text: "Gets the request" },
];
</script>

<template>
  <div class="mx-auto mt-8 max-w-2xl" data-testid="tools-setup">
    <div class="text-center">
      <div class="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl border bg-card shadow-xs">
        <Box class="size-6 text-muted-foreground" />
      </div>
      <h2 class="text-base font-semibold">Agents can use your CLIs. Your logins stay in your vault.</h2>
      <p class="mx-auto mt-2 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
        MintKeep runs gh, git, Doppler and Depot in a small sandbox on this Mac, and adds the login outside it. An agent can run the commands, but it can't
        read the logins. MintKeep asks you before an agent changes something.
      </p>
    </div>

    <ol class="mt-7 grid grid-cols-4 overflow-hidden rounded-lg border bg-card shadow-xs max-sm:grid-cols-1" aria-label="How a command runs">
      <li v-for="(s, i) in STEPS" :key="s.title" class="relative px-4 py-3 not-first:border-l max-sm:not-first:border-t max-sm:not-first:border-l-0">
        <span v-if="i" class="absolute top-1/2 -left-2.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-full border bg-card max-sm:hidden" aria-hidden="true">
          <ArrowRight class="size-3 text-muted-foreground" />
        </span>
        <p class="text-[13px] font-medium">{{ s.title }}</p>
        <p class="mt-0.5 text-xs text-muted-foreground">{{ s.text }}</p>
      </li>
    </ol>

    <ul class="mt-4 divide-y rounded-lg border bg-card shadow-xs" aria-label="The commands">
      <li v-for="id in SERVICE_IDS" :key="id" class="flex items-center gap-3 px-4 py-2.5 text-[13px]">
        <component :is="SERVICE_ICON[id]" class="size-4 shrink-0 text-muted-foreground" />
        <span class="w-20 shrink-0 font-medium">{{ SERVICES[id].name }}</span>
        <span class="flex w-36 shrink-0 gap-3 font-mono text-[12px]"><span v-for="t in SERVICES[id].tools" :key="t">{{ toolCommand(t) }}</span></span>
        <span class="min-w-0 truncate text-muted-foreground max-sm:hidden">{{ SERVICES[id].about }}</span>
      </li>
    </ul>

    <div class="mt-6 text-center">
      <p v-if="tools.unsupported" class="inline-flex items-center gap-1.5 text-[13px] text-amber-700 dark:text-amber-300" data-testid="tools-unsupported">
        <TriangleAlert class="size-4 shrink-0" /> {{ tools.unsupported }}
      </p>
      <template v-else>
        <ErrorNote v-if="setup.status === 'failed'" class="mb-4 text-left" data-testid="tools-setup-error">{{ setup.message }}</ErrorNote>
        <div v-if="downloading" class="mx-auto max-w-sm" data-testid="tools-setup-progress">
          <div class="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Download" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
            <div class="h-full rounded-full bg-emerald-500 transition-[width] duration-300" :style="{ width: `${percent}%` }" />
          </div>
          <p class="mt-2 flex items-center justify-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            <LoaderCircle class="size-3.5 animate-spin" /> {{ mb(setup.done ?? 0) }} of {{ mb(setup.total) }} MB
          </p>
        </div>
        <Button v-else data-testid="tools-setup-button" @click="store.setUpTools()">
          {{ setup.status === "failed" ? "Try again" : "Set up" }}
        </Button>
        <p v-if="!downloading" class="mt-3 text-xs text-muted-foreground">
          Downloads {{ mb(setup.total) }} MB. Your own gh and git stay as they are.
          <LinkButton data-testid="tools-docs" @click="store.openLink('tools-docs')">How it works</LinkButton>
        </p>
      </template>
    </div>
  </div>
</template>
