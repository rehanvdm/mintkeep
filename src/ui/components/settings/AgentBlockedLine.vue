<script setup lang="ts">
import { ref } from "vue";
import { ChevronRight, Copy } from "lucide-vue-next";
import type { AgentBlockEntry, GuardKind } from "../../../shared/agents";
import type { AppStore } from "../../composables/useAppState";
import { TONE } from "@/lib/tones";
import { cn, formatTime } from "@/lib/utils";
import Badge from "../ui/Badge.vue";
import Button from "../ui/Button.vue";

const props = defineProps<{ store: AppStore; b: AgentBlockEntry }>();

const KIND: Record<GuardKind, string> = { path: "AWS files", print: "Prints credentials", env: "Secret env vars", profile: "Not scoped" };
const KIND_HINT: Record<GuardKind, string> = {
  path: "Tried to read or list the files in ~/.aws",
  print: "The command's output would be credentials or tokens",
  env: "The command would print AWS secrets from the environment",
  profile: "Used a profile's own credentials, not its scoped .agent profile",
};
const firstLine = (b: AgentBlockEntry) => (b.what ? b.what.split("\n")[0] + (b.what.includes("\n") ? " …" : "") : KIND_HINT[b.kind]);
const open = ref(false);
const copy = () => props.store.copyBlockedCommand(props.b.id);
</script>

<template>
  <div data-testid="agents-blocked">
    <component
      :is="b.what ? 'button' : 'div'"
      :type="b.what ? 'button' : undefined"
      :aria-expanded="b.what ? open : undefined"
      :class="cn('flex w-full items-center gap-3 rounded-r-md py-2 pl-3 text-left', b.what && 'cursor-default hover:bg-muted/40')"
      data-testid="agents-blocked-toggle"
      @click="b.what && (open = !open)"
    >
      <ChevronRight :class="cn('-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90', !b.what && 'invisible')" />
      <div class="min-w-0 flex-1">
        <p class="truncate text-[13px]">
          <span>{{ b.tool ?? "Blocked" }}</span>
          <template v-if="b.folder">
            <span class="text-muted-foreground"> · in </span>
            <span class="font-mono text-[12.5px]">{{ b.folder }}</span>
          </template>
          <span v-if="b.count > 1" class="text-muted-foreground" data-testid="agents-blocked-count"> · {{ b.count }}×</span>
        </p>
        <p v-if="!open" :class="cn('truncate text-xs text-muted-foreground', b.what && 'font-mono text-[11.5px]')" data-testid="agents-blocked-what">
          {{ firstLine(b) }}
        </p>
      </div>
      <Badge :class="cn('font-normal', TONE.no)" :title="KIND_HINT[b.kind]" data-testid="agents-blocked-kind">{{ KIND[b.kind] }}</Badge>
      <span class="min-w-16 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{{ formatTime(b.at) }}</span>
    </component>
    <div v-if="b.what && open" class="pb-3 pl-[34px]" data-testid="agents-blocked-full">
      <div class="overflow-hidden rounded-md border bg-muted/30">
        <div class="flex h-8 items-center gap-2 border-b pr-1 pl-3">
          <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{ KIND_HINT[b.kind] }}</span>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 text-muted-foreground"
            title="Copy the command"
            aria-label="Copy the command"
            data-testid="agents-blocked-copy"
            @click="copy"
          >
            <Copy class="size-3.5" />
          </Button>
        </div>
        <pre
          class="selectable max-h-60 overflow-auto px-3 py-2.5 font-mono text-[11.5px] leading-[1.6] break-words whitespace-pre-wrap text-foreground/90"
          data-testid="agents-blocked-command"
          >{{ b.what }}</pre>
      </div>
    </div>
  </div>
</template>
