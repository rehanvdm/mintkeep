<script setup lang="ts">
// Account numbers never show: an unnamed account's rows offer "Name account" instead.
import { computed, ref } from "vue";
import {
  ContextMenuContent,
  ContextMenuPortal,
  ContextMenuRoot,
  ContextMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "reka-ui";
import { createReusableTemplate } from "@vueuse/core";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Ellipsis, FolderPlus, Pencil, Trash2 } from "lucide-vue-next";
import type { ActiveSession, Bookmark, LegacySsoSummary, ProfileSummary, SsoSessionSummary } from "../../shared/types";
import type { AgentGrantEntry } from "../../shared/agents";
import { buildListing, needsAccountName, profileGroup, rowLabel, type ListedAccount, type ListedGroup, type Organisation } from "../../shared/profileListing";
import { cn, formatAccountId, plural, shortUrl } from "@/lib/utils";
import GroupAvatar from "./GroupAvatar.vue";
import type { ColourId } from "../../shared/colours";
import type { RowClick } from "../../shared/settings";
import { useNow } from "../composables/useNow";
import ProfileRow, { type ProfileAction } from "./ProfileRow.vue";
import Button from "./ui/Button.vue";
import { menuClass, menuItemClass } from "./ui/menu";

export type GroupAction = "toggle" | "rename" | "up" | "down" | "delete";

const props = defineProps<{
  profiles: ProfileSummary[];
  org: Organisation;
  bookmarks: Bookmark[];
  sessions: ActiveSession[];
  ssoSessions: SsoSessionSummary[];
  legacySso: LegacySsoSummary[];
  opening: Set<string>;
  starting: Set<string>;
  firefox?: boolean;
  /** Longest first. */
  grants?: AgentGrantEntry[];
  rowClick?: RowClick;
}>();
const emit = defineEmits<{
  open: [name: string, destination?: string, label?: string];
  action: [action: ProfileAction, name: string];
  group: [action: GroupAction, group: ListedGroup];
  move: [name: string, group: string | null];
  colour: [name: string, colour: ColourId | null];
  copy: [text: string, what: string];
  endGrant: [name: string, caller: string, chat?: string];
  agentRequest: [requestId: string | undefined];
  newGroup: [];
}>();

const groups = computed(() => buildListing(props.profiles, props.org));
const hasGroups = computed(() => props.org.groups.length > 0);
const NONE: never[] = [];
function byProfile<T extends { profile?: string }>(list: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) if (x.profile) m.set(x.profile, [...(m.get(x.profile) ?? []), x]);
  return m;
}
const pins = computed(() => byProfile(props.bookmarks));
const now = useNow();
/** A session can expire while the window is open. */
const sessionBy = computed(() => new Map(props.sessions.filter((s) => Date.parse(s.expiresAt) > now.value).map((s) => [s.profile, s])));
const grantsBy = computed(() => byProfile(props.grants ?? []));
const ssoBy = computed(() => new Map(props.ssoSessions.map((s) => [s.name, { name: s.name, login: s.login }])));
const legacyBy = computed(() => new Map(props.legacySso.flatMap((g) => g.profiles.map((p) => [p, { name: shortUrl(g.startUrl), login: g.login }]))));

const profilesIn = (g: ListedGroup) => g.accounts.flatMap((a) => a.profiles);
const orgGroup = (g: ListedGroup) => props.org.groups.find((x) => x.id === g.id) ?? { id: g.id ?? "-", name: g.name ?? "" };
const groupOf = (p: ProfileSummary) => profileGroup(props.org, p);
/** The profile being dragged, and the group under the pointer ("" = Ungrouped). */
const dragging = ref<string>();
const over = ref<string>();
const showUngroupDrop = computed(() => Boolean(dragging.value) && !groups.value.some((g) => !g.id));
function dragStart(e: DragEvent) {
  const name = (e.target as HTMLElement).closest<HTMLElement>("[data-profile]")?.dataset.profile;
  if (!name || !e.dataTransfer) return;
  dragging.value = name;
  e.dataTransfer.effectAllowed = "move";
  // WebKit starts a drag only with some data set.
  e.dataTransfer.setData("text/plain", name);
}
const dragEnd = () => (dragging.value = over.value = undefined);
function dragOver(e: DragEvent, id: string | undefined) {
  if (!dragging.value) return;
  e.preventDefault();
  over.value = id ?? "";
}
function dragLeave(e: DragEvent) {
  if (!(e.currentTarget as Node).contains(e.relatedTarget as Node | null)) over.value = undefined;
}
function drop(e: DragEvent, id: string | undefined) {
  const p = props.profiles.find((x) => x.name === dragging.value);
  dragEnd();
  if (!p) return;
  e.preventDefault();
  if (groupOf(p) !== id) emit("move", p.name, id ?? null);
}
const dropClass = (id: string | undefined) => (dragging.value && over.value === (id ?? "") ? "ring-2 ring-sky-500/70 dark:ring-sky-400/70" : "");
const activeIn = (g: ListedGroup) => profilesIn(g).filter((p) => sessionBy.value.has(p.name)).length;

/** An unnamed account would have to show its number, so its profiles are plain rows instead. */
const hasHeader = (a: ListedAccount) => Boolean(a.name && a.profiles.length > 1);

const groupMenuClass = cn(menuClass, "min-w-48");
const [DefineGroupItems, GroupItems] = createReusableTemplate<{ g: ListedGroup; gi: number }>();
</script>

<template>
  <DefineGroupItems v-slot="{ g, gi }">
    <DropdownMenuItem :class="menuItemClass" data-testid="group-rename" @select="emit('group', 'rename', g)">
      <Pencil class="size-3.5 text-muted-foreground" /> Edit group…
    </DropdownMenuItem>
    <DropdownMenuItem :class="menuItemClass" :disabled="gi === 0" data-testid="group-up" @select="emit('group', 'up', g)">
      <ArrowUp class="size-3.5 text-muted-foreground" /> Move up
    </DropdownMenuItem>
    <DropdownMenuItem :class="menuItemClass" :disabled="gi >= org.groups.length - 1" data-testid="group-down" @select="emit('group', 'down', g)">
      <ArrowDown class="size-3.5 text-muted-foreground" /> Move down
    </DropdownMenuItem>
    <DropdownMenuSeparator class="my-1 h-px bg-border" />
    <DropdownMenuItem
      :class="[menuItemClass, 'text-destructive data-[highlighted]:text-destructive']"
      data-testid="group-delete"
      @select="emit('group', 'delete', g)"
    >
      <Trash2 class="size-3.5" /> Delete group
    </DropdownMenuItem>
  </DefineGroupItems>
  <div class="space-y-4" @dragstart="dragStart" @dragend="dragEnd">
    <section
      v-for="(g, gi) in groups"
      :key="g.id ?? '-'"
      class="group/group rounded-xl border bg-card/60 shadow-xs dark:bg-card/40"
      :class="dropClass(g.id)"
      data-testid="group"
      :data-group="g.id ?? ''"
      :data-folded="g.collapsed || undefined"
      @dragover="dragOver($event, g.id)"
      @dragleave="dragLeave"
      @drop="drop($event, g.id)"
    >
      <ContextMenuRoot :modal="false">
      <ContextMenuTrigger as-child :disabled="!g.id">
      <header class="flex h-10 items-center gap-1 rounded-t-xl pr-1.5 pl-2.5 data-[state=open]:bg-accent/50">
        <button
          class="flex min-w-0 items-center gap-2 rounded-md py-1 pr-1 text-[13px] font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          :aria-expanded="!g.collapsed"
          data-testid="group-toggle"
          @click="emit('group', 'toggle', g)"
        >
          <GroupAvatar v-if="g.id" :group="orgGroup(g)" :size="22" />
          <span :class="['truncate', !g.id && 'text-muted-foreground']" data-testid="group-name">{{ g.id ? g.name : "Ungrouped" }}</span>
          <ChevronRight v-if="g.collapsed" class="size-3.5 shrink-0 text-muted-foreground" />
          <ChevronDown v-else class="size-3.5 shrink-0 text-muted-foreground" />
        </button>
        <span v-if="activeIn(g)" class="ml-1 truncate text-xs text-emerald-700 dark:text-emerald-400" data-testid="group-active">
          · {{ activeIn(g) }} active
        </span>
        <span v-if="g.collapsed" class="ml-1 truncate text-xs text-muted-foreground" data-testid="group-count">
          · {{ plural(g.accounts.length, "account", "accounts") }}
        </span>
        <DropdownMenuRoot v-if="g.id" :modal="false">
          <DropdownMenuTrigger as-child>
            <Button
              variant="ghost"
              size="icon"
              class="ml-auto size-6 text-muted-foreground opacity-0 group-hover/group:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
              :aria-label="`Actions for group ${g.name}`" data-testid="group-menu">
              <Ellipsis class="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="end"
              :side-offset="4"
              :class="groupMenuClass"
              data-testid="group-menu-content"
            >
              <GroupItems :g="g" :gi="gi" />
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      </header>
      </ContextMenuTrigger>
      <ContextMenuPortal v-if="g.id">
        <ContextMenuContent :class="groupMenuClass" data-testid="group-context-content">
          <GroupItems :g="g" :gi="gi" />
        </ContextMenuContent>
      </ContextMenuPortal>
      </ContextMenuRoot>

      <div
        v-if="g.accounts.length === 0 && !g.collapsed"
        class="mx-2 mb-2 rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground"
        data-testid="group-empty"
      >
        No accounts yet. Use <span class="font-medium text-foreground">⋯ → Move to group</span> on a row, or drag a row here.
      </div>
      <div v-else-if="!g.collapsed" class="px-1 pb-1.5">
        <div v-for="a in g.accounts" :key="a.key" data-testid="account" :data-account="a.accountId ?? ''">
          <div v-if="hasHeader(a)" class="flex items-baseline gap-2 px-2 pt-2 pb-0.5" data-testid="account-header">
            <span class="selectable truncate text-[13.5px] font-medium" :title="formatAccountId(a.accountId!)" data-testid="account-title">{{ a.name }}</span>
          </div>
          <ul :class="hasHeader(a) ? 'pl-4' : ''">
            <ProfileRow
              v-for="(p, i) in a.profiles"
              :key="p.name"
              :profile="p"
              :label="rowLabel(org, p, a.profiles.length === 1)"
              :nested="hasHeader(a)"
              :ask-name="i === 0 && needsAccountName(org, a.accountId)"
              :note="org.profileMeta[p.name]?.note"
              :session="sessionBy.get(p.name)"
              :sso="p.ssoSession ? ssoBy.get(p.ssoSession) : legacyBy.get(p.name)"
              :pins="pins.get(p.name) ?? NONE"
              :opening="opening.has(p.name)"
              :starting="starting.has(p.name)"
              :groups="org.groups"
              :group-id="groupOf(p)"
              :firefox="firefox"
              :colour="org.profileMeta[p.name]?.colour"
              :export-as="org.profileMeta[p.name]?.exportAs"
              :grants="grantsBy.get(p.name)"
              :row-click="rowClick"
              :draggable="hasGroups && p.sources.length ? 'true' : undefined"
              :data-dragging="dragging === p.name || undefined"
              @open="(n, d, l) => emit('open', n, d, l)"
              @action="(...a) => emit('action', ...a)"
              @move="(n, to) => emit('move', n, to)"
              @colour="(n, c) => emit('colour', n, c)"
              @copy="(t, w) => emit('copy', t, w)"
              @end-grant="(n, c, chat) => emit('endGrant', n, c, chat)"
              @agent-request="(id) => emit('agentRequest', id)"
            />
          </ul>
        </div>
      </div>
    </section>
    <div
      v-if="showUngroupDrop"
      :class="['rounded-xl border border-dashed py-3 text-center text-xs text-muted-foreground', dropClass(undefined)]"
      data-testid="ungroup-drop"
      @dragover="dragOver($event, undefined)"
      @dragleave="dragLeave"
      @drop="drop($event, undefined)"
    >
      Drop here to take it out of its group
    </div>
    <button
      class="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      data-testid="new-group"
      @click="emit('newGroup')"
    >
      <FolderPlus class="size-3.5" /> New group
    </button>
  </div>
</template>
