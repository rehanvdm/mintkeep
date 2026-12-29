<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from "vue";
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { AppWindow, Bookmark as BookmarkIcon, CornerDownLeft, Pin, Search, CircleStop, SquareTerminal } from "lucide-vue-next";
import type { AccountMeta, Bookmark, ProfileMeta, ProfileSummary, RecentVisit } from "../../shared/types";
import { paletteCommands, paletteItems, paletteSections, type PaletteCommandId, type PaletteItem } from "../../shared/palette";
import { displayName } from "../../shared/profileListing";
import { cn, NO_PASSWORD_MANAGER } from "@/lib/utils";
import Kbd from "./ui/Kbd.vue";
import FirefoxLogo from "./icons/FirefoxLogo.vue";
import { colourOf, type ColourId } from "../../shared/colours";

const props = defineProps<{
  profiles: ProfileSummary[];
  bookmarks: Bookmark[];
  recents: RecentVisit[];
  accounts?: Record<string, AccountMeta>;
  profileMeta?: Record<string, ProfileMeta>;
  colours?: Record<string, ColourId>;
  firefox?: boolean;
  activeSessions?: number;
}>();
const open = defineModel<boolean>("open", { default: false });
const emit = defineEmits<{ openConsole: [name: string, destination?: string, label?: string]; openTerminal: [name: string]; command: [id: PaletteCommandId] }>();

const query = ref("");
const active = ref(0);
const listEl = ref<HTMLElement>();

const items = computed(() =>
  paletteItems({
    profiles: props.profiles,
    bookmarks: props.bookmarks,
    recents: props.recents,
    query: query.value,
    accounts: props.accounts,
    profileMeta: props.profileMeta,
  }),
);
const sections = computed(() => paletteSections(items.value));
/** Commands come first, so the items' flat indexes follow them. */
const commands = computed(() => paletteCommands(query.value, { activeSessions: props.activeSessions ?? 0 }));
const COMMAND_ICON: Record<PaletteCommandId, Component> = { "stop-all": CircleStop, bookmarks: BookmarkIcon, tools: SquareTerminal };
const total = computed(() => commands.value.length + items.value.length);

function icon(item: PaletteItem): Component {
  if (item.terminal) return SquareTerminal;
  if (item.kind === "bookmark") return BookmarkIcon;
  return props.firefox ? FirefoxLogo : AppWindow;
}

watch(query, () => (active.value = 0));
watch(open, (o) => {
  if (o) {
    query.value = "";
    active.value = 0;
  }
});

function move(delta: number) {
  const n = total.value;
  if (!n) return;
  active.value = (active.value + delta + n) % n;
  nextTick(() => listEl.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" }));
}

function choose(i = active.value) {
  const command = commands.value[i];
  if (command) {
    open.value = false;
    emit("command", command.id);
    return;
  }
  const item = items.value[i - commands.value.length];
  if (!item) return;
  open.value = false;
  if (item.terminal) emit("openTerminal", item.profile.name);
  else if (item.kind === "home") emit("openConsole", item.profile.name);
  else emit("openConsole", item.profile.name, item.destination, item.title);
}

</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay
        class="fixed inset-0 z-40 bg-black/25 data-[state=open]:animate-in data-[state=open]:fade-in-0 dark:bg-black/50"
      />
      <DialogContent
        class="fixed inset-x-0 top-[12%] z-50 mx-auto w-[min(640px,calc(100vw-32px))] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]"
        data-testid="palette"
      >
        <DialogTitle class="sr-only">Command palette</DialogTitle>
        <DialogDescription class="sr-only">Search profiles, AWS services and bookmarks, and open the AWS console.</DialogDescription>
        <div class="flex items-center gap-2 border-b px-3">
          <Search class="size-4 shrink-0 text-muted-foreground" />
          <input
            v-model="query"
            class="h-11 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
            placeholder="Profile or bookmark… e.g. prod lambda"
            aria-label="Search profiles, services and bookmarks"
            aria-controls="palette-results"
            :aria-activedescendant="total ? `palette-option-${active}` : undefined"
            spellcheck="false"
            autocomplete="off"
            v-bind="NO_PASSWORD_MANAGER"
            data-testid="palette-input"
            @keydown.down.prevent="move(1)"
            @keydown.up.prevent="move(-1)"
            @keydown.enter.prevent="choose()"
          />
        </div>
        <div id="palette-results" ref="listEl" class="max-h-[380px] overflow-y-auto p-1.5" role="listbox" aria-label="Results">
          <p v-if="total === 0" class="px-3 py-8 text-center text-[13px] text-muted-foreground" data-testid="palette-empty">
            Nothing found. Try a profile and a service, like “prod s3”.
          </p>
          <section v-if="commands.length" aria-label="Commands">
            <p class="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground">Commands</p>
            <div
              v-for="(c, index) in commands"
              :id="`palette-option-${index}`"
              :key="c.id"
              role="option"
              :aria-selected="index === active"
              :data-active="index === active"
              :data-command="c.id"
              :class="cn('flex h-9 items-center gap-2.5 rounded-md px-2 text-[13px]', index === active && 'bg-accent text-accent-foreground')"
              data-testid="palette-command"
              @mousemove="active = index"
              @click="choose(index)"
            >
              <component :is="COMMAND_ICON[c.id]" class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="truncate font-medium">{{ c.title }}</span>
              <span v-if="c.hint" class="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">{{ c.hint }}</span>
            </div>
          </section>
          <section v-for="s in sections" :key="s.title + s.items[0]!.index" :aria-label="s.title">
            <p class="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground">{{ s.title }}</p>
            <div
              v-for="{ item, index } in s.items"
              :id="`palette-option-${index + commands.length}`"
              :key="item.key"
              role="option"
              :aria-selected="index + commands.length === active"
              :data-active="index + commands.length === active"
              :data-kind="item.kind"
              :class="cn('relative flex h-9 items-center gap-2.5 rounded-md px-2 text-[13px]', index + commands.length === active && 'bg-accent text-accent-foreground')"
              data-testid="palette-item"
              @mousemove="active = index + commands.length"
              @click="choose(index + commands.length)"
            >
              <component :is="icon(item)" mono class="size-3.5 shrink-0 text-muted-foreground" />
              <span
                v-if="colours?.[item.profile.name]"
                aria-hidden="true"
                class="absolute top-1.5 bottom-1.5 left-0 w-[2px] rounded-full"
                :style="{ background: colourOf(colours[item.profile.name]!).hex }"
                data-testid="palette-colour"
              />
              <!-- The profile first, then the page: people look for the profile. -->
              <span v-if="item.kind === 'home'" class="truncate font-medium" data-testid="palette-title">{{ item.title }}</span>
              <template v-else>
                <span class="shrink-0 font-medium" data-testid="palette-profile">{{ displayName({ profileMeta: profileMeta ?? {} }, item.profile) }}</span>
                <span class="shrink-0 text-muted-foreground">·</span>
                <span class="truncate text-muted-foreground" data-testid="palette-title">{{ item.title }}</span>
                <Pin v-if="item.pinned" class="size-3 shrink-0 text-muted-foreground" aria-label="Pinned to this profile" />
              </template>
              <span v-if="item.match" class="ml-auto max-w-[45%] shrink-0 truncate pl-2 text-xs text-muted-foreground" :title="item.match" data-testid="palette-match">{{ item.match }}</span>
            </div>
          </section>
        </div>
        <div class="flex items-center gap-3 border-t px-3 py-2 text-[11px] text-muted-foreground">
          <span class="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
          <span class="flex items-center gap-1"><Kbd><CornerDownLeft class="size-3" /></Kbd> {{ commands[active] ? "run" : "sign in and open" }}</span>
          <span class="flex items-center gap-1"><Kbd>esc</Kbd> close</span>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
