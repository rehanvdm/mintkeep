<script setup lang="ts">
// A row is quiet at rest: hover or keyboard focus reveals the details and most actions. It never shows the account
// number.
import { computed, nextTick, ref, watch } from "vue";
import { createReusableTemplate } from "@vueuse/core";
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "reka-ui";
import {
  AppWindow,
  Bookmark as BookmarkIcon,
  BookmarkPlus,
  Check,
  ChevronRight,
  ClipboardCopy,
  Copy,
  CopyPlus,
  Ellipsis,
  FolderInput,
  FolderPlus,
  KeyRound,
  LoaderCircle,
  LogOut,
  Palette,
  Play,
  Square,
  SquarePen,
  SquareTerminal,
  Tag,
  Trash2,
} from "lucide-vue-next";
import type { AccountGroup, ActiveSession, Bookmark, ProfileSummary, SsoLoginState } from "../../shared/types";
import { grantLeft, type AgentGrantEntry } from "../../shared/agents";
import { canDuplicate, consoleUnavailableReason, kindText } from "../../shared/profileListing";
import { cn, formatAccountId } from "@/lib/utils";
import { COLOURS, colourOf, type ColourId } from "../../shared/colours";
import { importLabel } from "../../shared/imports";
import type { RowClick } from "../../shared/settings";
import { useNow } from "../composables/useNow";
import AgentGrantBadge from "./AgentGrantBadge.vue";
import AgentGrantList from "./AgentGrantList.vue";
import SessionTimer from "./SessionTimer.vue";
import FirefoxLogo from "./icons/FirefoxLogo.vue";
import Button from "./ui/Button.vue";
import { menuClass, menuItemClass } from "./ui/menu";

export type ProfileAction =
  | "import"
  | "legacy"
  | "edit"
  | "delete"
  | "bookmark"
  | "bookmarks"
  | "duplicate"
  | "env"
  | "terminal"
  | "start"
  | "stop"
  | "signout"
  | "name-account"
  | "move-role"
  | "move-sso"
  | "import-tool";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  profile: ProfileSummary;
  label: { title: string; sub?: string; profileName?: string };
  /** Under an account header. */
  nested?: boolean;
  askName?: boolean;
  note?: string;
  session?: ActiveSession;
  sso?: { name: string; login: SsoLoginState };
  pins: Bookmark[];
  opening: boolean;
  starting: boolean;
  groups: AccountGroup[];
  groupId?: string;
  firefox?: boolean;
  colour?: ColourId;
  exportAs?: string;
  /** Longest first. Expired ones are dropped here. */
  grants?: AgentGrantEntry[];
  rowClick?: RowClick;
}>();
const emit = defineEmits<{
  open: [name: string, destination?: string, label?: string];
  action: [action: ProfileAction, name: string];
  /** null = no group, "new" = make one first. */
  move: [name: string, group: string | null];
  /** null = none. */
  colour: [name: string, colour: ColourId | null];
  /** `what` is for the toast, e.g. "profile name". */
  copy: [text: string, what: string];
  endGrant: [name: string, caller: string, chat?: string];
  agentRequest: [requestId: string | undefined];
}>();

const details = computed(() => {
  const p = props.profile;
  const parts: { text: string; mono?: boolean }[] = [];
  if (props.label.profileName) parts.push({ text: `profile ${props.label.profileName}` });
  if (p.accountId) parts.push({ text: formatAccountId(p.accountId), mono: true });
  parts.push({ text: kindText(p) });
  if (p.roleName) parts.push({ text: p.roleName });
  if (p.kind === "role" && p.sourceProfile) parts.push({ text: `via ${p.sourceProfile}` });
  if (p.kind === "iam-user" && p.mfa) parts.push({ text: "MFA" });
  if (p.region) parts.push({ text: p.region });
  return parts;
});

const disabledReason = computed(() => consoleUnavailableReason(props.profile));
const plainKeys = computed(() => props.profile.kind === "iam-user" && !props.profile.vault && !props.profile.legacy && !props.profile.importFrom);
/** A Leapp profile waiting to be imported isn't in the AWS files yet, so the row has no menu. */
const outside = computed(() => props.profile.sources.length === 0);
/**
 * ⌘K still opens it. An old-format profile switches to an `[sso-session]` first, so it needs a start URL and a region.
 */
const plainSso = computed(() => {
  const p = props.profile;
  return p.kind === "sso" && !p.vault && Boolean(p.ssoSession || (p.ssoStartUrl && p.ssoRegion));
});
/** It takes the console buttons' place (an SSO profile keeps ■). */
const vaultMove = computed<{ action: ProfileAction; testid: string; title: string; text?: string } | undefined>(() => {
  const p = props.profile;
  if (p.legacy)
    return {
      action: "legacy",
      testid: "legacy-row-import",
      title: "Its keys are still encrypted by the old CloudGlance app. Move them into the vault, with the other CloudGlance profiles and bookmarks.",
    };
  if (plainKeys.value)
    return { action: "import", testid: "move-to-vault", title: "Its access keys are in plain text on disk. Move them into the encrypted vault. Shows what changes first." };
  if (p.importFrom)
    return {
      action: "import-tool",
      testid: "import-tool-row",
      title: `${importLabel(p.importFrom)} holds its credentials. Import them into the vault. Shows what changes first.`,
      text: `Import from ${importLabel(p.importFrom)}`,
    };
  if (p.plainRole)
    return { action: "move-role", testid: "move-role-to-vault", title: "Let MintKeep assume this role with its IAM user's keys from the vault. Shows what changes first." };
  if (plainSso.value)
    return {
      action: "move-sso",
      testid: "move-sso-to-vault",
      title: `The AWS CLI keeps the sign-in to ${p.ssoSession ?? p.ssoStartUrl} in a plain-text file. Move it into the encrypted vault. Shows what changes first.`,
    };
  return undefined;
});
const busy = computed(() => props.opening || props.starting);
const now = useNow();
/** ProfileList passes live sessions only. */
const active = computed(() => Boolean(props.session));
/** The hidden state isn't saved. */
const liveGrants = computed(() => (props.grants ?? []).filter((g) => grantLeft(g, now.value) > 0));
const grantsHidden = ref(false);
const grantsOpen = computed(() => liveGrants.value.length > 0 && !grantsHidden.value);
// A new grant is new access: show the list again.
watch(
  () => liveGrants.value.length,
  (n, old) => {
    if (n > old) grantsHidden.value = false;
  },
);
/** Keep the actions shown while the ⋯ menu is open (the pointer is over the menu, not the row). */
const menuOpen = ref(false);
const contextOpen = ref(false);
const consoleMenuOpen = ref(false);
const [DefineMenuItems, MenuItems] = createReusableTemplate();
const reveal = computed(() => menuOpen.value || contextOpen.value || consoleMenuOpen.value || busy.value);
const rowEl = ref<HTMLElement>();
/** ⋯ opens downward so Edit, the most used item, is next to the pointer: when the menu doesn't fit below the
 * row, the list scrolls up first. Only the last rows, with no room to scroll, still open upward. */
watch(menuOpen, async (open) => {
  if (!open) return;
  await nextTick();
  const menu = document.querySelector<HTMLElement>('[data-testid="profile-menu-content"]');
  if (!rowEl.value || !menu) return;
  const short = rowEl.value.getBoundingClientRect().bottom + 6 + menu.offsetHeight + 8 - window.innerHeight;
  if (short > 0) rowEl.value.closest("main")?.scrollBy({ top: short });
});
/** Details, console buttons and ⋯ show on hover / keyboard focus; ▶ / ■ always shows. Opacity, not
 * `invisible`, so they keep their place and stay clickable. */
const hoverOnly = computed(() =>
  cn("opacity-0 transition-opacity duration-100 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100", reveal.value && "opacity-100"),
);

const consoleButton = computed(() =>
  props.firefox ? { key: "firefox", where: "Firefox" } : { key: "console", where: "your default browser" },
);
const copyItems = computed(() => [
  { key: "profile", label: "Copy profile name", what: "profile name", text: props.profile.name },
  ...(props.exportAs ? [{ key: "export", label: "Copy export name", what: "export name", text: props.exportAs }] : []),
  ...(props.profile.accountId ? [{ key: "account", label: "Copy account ID", what: "account ID", text: props.profile.accountId }] : []),
]);

/** The row's CLI and console buttons show and work for it: the row click may do what they do. */
const canOpen = computed(() => props.profile.canOpenConsole && !vaultMove.value && !props.opening);
/** Ignores clicks on the row's controls and text selections. */
function onRowClick(e: MouseEvent) {
  if (!props.rowClick || props.rowClick === "none") return;
  if ((e.target as Element).closest("button, a, input, textarea, select") || window.getSelection()?.toString()) return;
  if (canOpen.value) {
    if (props.rowClick === "console") emit("open", props.profile.name);
    else emit("action", "terminal", props.profile.name);
  }
}

const rowMenuClass = cn(menuClass, "max-w-80 min-w-48");
const iconButton = "size-7 shrink-0 text-muted-foreground hover:text-foreground";
</script>

<template>
  <DefineMenuItems>
    <DropdownMenuItem :class="menuItemClass" data-testid="menu-edit" @select="emit('action', 'edit', profile.name)">
      <SquarePen class="size-3.5 text-muted-foreground" /> Edit profile
    </DropdownMenuItem>
    <DropdownMenuSub>
      <DropdownMenuSubTrigger :class="menuItemClass" data-testid="menu-move">
        <FolderInput class="size-3.5 text-muted-foreground" /> Move to group
        <ChevronRight class="ml-auto size-3.5 text-muted-foreground" />
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent :side-offset="6" :class="cn(rowMenuClass, 'max-w-72 min-w-44')" data-testid="menu-move-content">
          <DropdownMenuItem v-for="g in groups" :key="g.id" :class="menuItemClass" data-testid="menu-move-group" @select="emit('move', profile.name, g.id)">
            <Check :class="['size-3.5', g.id === groupId ? '' : 'invisible']" /> <span class="truncate">{{ g.name }}</span>
          </DropdownMenuItem>
          <DropdownMenuItem v-if="groupId" :class="menuItemClass" data-testid="menu-move-none" @select="emit('move', profile.name, null)">
            <span class="size-3.5" /> No group
          </DropdownMenuItem>
          <DropdownMenuSeparator v-if="groups.length" class="my-1 h-px bg-border" />
          <DropdownMenuItem :class="menuItemClass" data-testid="menu-move-new" @select="emit('move', profile.name, 'new')">
            <FolderPlus class="size-3.5 text-muted-foreground" /> New group
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
    <DropdownMenuSub>
      <DropdownMenuSubTrigger :class="menuItemClass" data-testid="menu-colour">
        <Palette class="size-3.5 text-muted-foreground" /> Colour
        <span v-if="colour" class="ml-auto size-2.5 rounded-full" :style="{ background: colourOf(colour).hex }" />
        <ChevronRight :class="['size-3.5 text-muted-foreground', colour ? '' : 'ml-auto']" />
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent :side-offset="6" :class="cn(rowMenuClass, 'min-w-40')" data-testid="menu-colour-content">
          <DropdownMenuItem
            v-for="c in COLOURS"
            :key="c.id"
            :class="menuItemClass"
            :data-colour="c.id"
            data-testid="menu-colour-item"
            @select="emit('colour', profile.name, c.id)"
          >
            <Check :class="['size-3.5', c.id === colour ? '' : 'invisible']" />
            <span class="size-3 rounded-full" :style="{ background: c.hex }" /> {{ c.label }}
          </DropdownMenuItem>
          <template v-if="colour">
            <DropdownMenuSeparator class="my-1 h-px bg-border" />
            <DropdownMenuItem :class="menuItemClass" data-testid="menu-colour-none" @select="emit('colour', profile.name, null)">
              <span class="size-3.5" /> No colour
            </DropdownMenuItem>
          </template>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
    <DropdownMenuItem :class="menuItemClass" data-testid="menu-bookmark" @select="emit('action', 'bookmark', profile.name)">
      <BookmarkPlus class="size-3.5 text-muted-foreground" /> Add bookmark
    </DropdownMenuItem>
    <DropdownMenuItem v-if="profile.canOpenConsole" :class="menuItemClass" data-testid="menu-signout" @select="emit('action', 'signout', profile.name)">
      <LogOut class="size-3.5 text-muted-foreground" /> Sign out of the console
    </DropdownMenuItem>
    <DropdownMenuItem v-if="plainKeys" :class="menuItemClass" data-testid="menu-import" @select="emit('action', 'import', profile.name)">
      <KeyRound class="size-3.5 text-muted-foreground" /> Move keys to vault
    </DropdownMenuItem>
    <DropdownMenuItem v-if="plainSso" :class="menuItemClass" data-testid="menu-move-sso" @select="emit('action', 'move-sso', profile.name)">
      <KeyRound class="size-3.5 text-muted-foreground" /> Move sign-in to vault
    </DropdownMenuItem>
    <DropdownMenuSeparator class="my-1 h-px bg-border" />
    <DropdownMenuItem
      v-for="c in copyItems"
      :key="c.key"
      :class="menuItemClass"
      :data-testid="`menu-copy-${c.key}`"
      @select="emit('copy', c.text, c.what)"
    >
      <Copy class="size-3.5 text-muted-foreground" /> {{ c.label }}
      <span :class="['ml-auto max-w-36 truncate pl-3 text-xs text-muted-foreground', c.key === 'account' && 'font-mono']">{{ c.text }}</span>
    </DropdownMenuItem>
    <DropdownMenuItem v-if="profile.canOpenConsole" :class="menuItemClass" data-testid="menu-env" @select="emit('action', 'env', profile.name)">
      <ClipboardCopy class="size-3.5 text-muted-foreground" /> Copy env vars
    </DropdownMenuItem>
    <DropdownMenuSeparator class="my-1 h-px bg-border" />
    <DropdownMenuItem
      v-if="canDuplicate(profile)"
      :class="menuItemClass"
      title="A new profile with the same settings"
      data-testid="menu-duplicate"
      @select="emit('action', 'duplicate', profile.name)"
    >
      <CopyPlus class="size-3.5 text-muted-foreground" /> Duplicate
    </DropdownMenuItem>
    <DropdownMenuItem
      :class="[menuItemClass, 'text-destructive data-[highlighted]:text-destructive']"
      data-testid="menu-delete"
      @select="emit('action', 'delete', profile.name)"
    >
      <Trash2 class="size-3.5" /> Delete
    </DropdownMenuItem>
    <DropdownMenuSeparator class="my-1 h-px bg-border" />
    <p class="px-2 py-1.5 text-xs text-muted-foreground select-none" data-testid="menu-agent-hint">Your agent can also edit this</p>
  </DefineMenuItems>
  <ContextMenuRoot v-model:open="contextOpen" :modal="false">
  <ContextMenuTrigger as-child :disabled="outside">
  <li
    ref="rowEl"
    v-bind="$attrs"
    class="group/row relative rounded-md px-2 py-0.5 data-[dragging]:opacity-50 hover:bg-accent/50 has-[:focus-visible]:bg-accent/50 has-[[data-state=open]]:bg-accent/50 data-[state=open]:bg-accent/50"
    :data-profile="profile.name"
    data-testid="profile-row"
    :data-colour="colour"
    @click="onRowClick"
  >
    <span
      v-if="colour"
      aria-hidden="true"
      class="absolute top-1.5 bottom-1.5 left-0 w-[2px] rounded-full"
      :style="{ background: colourOf(colour).hex }"
      data-testid="row-colour"
    />
    <div class="flex min-h-8 items-center gap-2">
      <!-- The name keeps its width; the hover details only get what is left (they are invisible at rest). w-0 stops
           their nowrap text from counting as the row's minimum width. -->
      <div class="flex min-w-0 items-center gap-2">
        <span :class="['selectable min-w-12 truncate text-[13.5px]', !nested && 'font-medium']" data-testid="row-title">{{ label.title }}</span>
        <span v-if="label.sub" class="selectable min-w-0 shrink-[100] truncate text-[13.5px] text-muted-foreground" data-testid="row-profile">{{ label.sub }}</span>
        <button
          v-if="askName"
          class="flex shrink-0 items-center gap-1 rounded border border-dashed px-1.5 py-px text-[11px] text-muted-foreground hover:border-solid hover:bg-accent hover:text-foreground"
          title="Give this account a name, typed or looked up in AWS"
          :aria-label="`Name the account of ${profile.name}`"
          data-testid="name-account"
          @click="emit('action', 'name-account', profile.name)"
        >
          <Tag class="size-3" /> Name account
        </button>
        <SessionTimer v-if="session" :expires-at="session.expiresAt" :sso="sso" />
        <AgentGrantBadge
          v-if="liveGrants.length"
          :grants="liveGrants"
          :now="now"
          :open="grantsOpen"
          :profile="profile.name"
          @toggle="grantsHidden = !grantsHidden"
        />
      </div>

      <div class="flex flex-1 items-center justify-end gap-1" data-testid="row-actions">
        <div :class="cn('mr-1 hidden w-0 min-w-0 flex-1 truncate text-right text-xs text-muted-foreground sm:block', hoverOnly)" data-testid="profile-details">
          <template v-for="(part, i) in details" :key="i"
            ><span v-if="i" aria-hidden="true"> · </span><span :class="part.mono ? 'selectable font-mono' : ''">{{ part.text }}</span></template
          >
        </div>

        <span v-if="!vaultMove || vaultMove.action === 'move-sso'" :title="disabledReason" class="flex shrink-0 items-center" data-testid="console-group">
          <template v-if="profile.canOpenConsole">
            <Button v-if="busy" variant="ghost" size="icon" :class="iconButton" disabled :aria-label="`Starting a session for ${profile.name}`" data-testid="session-busy">
              <LoaderCircle class="size-3.5 animate-spin" />
            </Button>
            <Button
              v-else-if="active"
              variant="ghost"
              size="icon"
              :class="cn(iconButton, 'text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400')"
              :title="`Stop the session for ${profile.name} (forget its credentials)`"
              :aria-label="`Stop session for ${profile.name}`"
              data-testid="session-stop"
              @click="emit('action', 'stop', profile.name)"
            >
              <Square class="size-3 fill-current" />
            </Button>
            <!-- ▶ and the buttons after it wait until the SSO session is moved: "Move to vault" takes their place. ■ stays. -->
            <Button
              v-else-if="!plainSso"
              variant="ghost"
              size="icon"
              :class="cn(iconButton, 'hover:text-emerald-600 dark:hover:text-emerald-400')"
              :title="`Start a session for ${profile.name} without opening the console`"
              :aria-label="`Start session for ${profile.name}`"
              data-testid="session-start"
              @click="emit('action', 'start', profile.name)"
            >
              <Play class="size-3 fill-current" />
            </Button>
          </template>
          <span v-if="!plainSso" :class="cn('flex items-center', hoverOnly)" data-testid="console-buttons">
          <Button
            variant="ghost"
            size="icon"
            :class="iconButton"
            :disabled="!profile.canOpenConsole || opening"
            :title="profile.canOpenConsole ? `Open a terminal with ${profile.name}'s credentials (that window only)` : undefined"
            :aria-label="`Open a terminal for ${profile.name}`"
            data-testid="open-cli"
            @click="emit('action', 'terminal', profile.name)"
          >
            <SquareTerminal class="size-4" />
          </Button>
          <Button
            v-if="!pins.length"
            variant="ghost"
            size="icon"
            :class="iconButton"
            :disabled="!profile.canOpenConsole || opening"
            :title="profile.canOpenConsole ? `Open the console for ${profile.name} in ${consoleButton.where}` : undefined"
            :aria-label="`Open console for ${profile.name} in ${consoleButton.where}`"
            :data-testid="`open-${consoleButton.key}`"
            @click="emit('open', profile.name)"
          >
            <FirefoxLogo v-if="firefox" class="size-4" />
            <AppWindow v-else class="size-4" />
          </Button>
          <DropdownMenuRoot v-else v-model:open="consoleMenuOpen" :modal="false">
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                :class="iconButton"
                :disabled="!profile.canOpenConsole || opening"
                :title="profile.canOpenConsole ? `Open the console or a bookmark for ${profile.name} in ${consoleButton.where}` : undefined"
                :aria-label="`Open console or a bookmark for ${profile.name} in ${consoleButton.where}`"
                :data-testid="`open-${consoleButton.key}`"
              >
                <FirefoxLogo v-if="firefox" class="size-4" />
                <AppWindow v-else class="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuPortal>
              <DropdownMenuContent align="end" :side-offset="6" :class="rowMenuClass" data-testid="console-menu-content">
                <DropdownMenuItem :class="menuItemClass" data-testid="console-menu-console" @select="emit('open', profile.name)">
                  <FirefoxLogo v-if="firefox" class="size-3.5" />
                  <AppWindow v-else class="size-3.5 text-muted-foreground" />
                  AWS console
                </DropdownMenuItem>
                <DropdownMenuSeparator class="my-1 h-px bg-border" />
                <DropdownMenuItem
                  v-for="c in pins"
                  :key="c.id"
                  :class="menuItemClass"
                  :title="c.url"
                  data-testid="console-menu-bookmark"
                  @select="emit('open', profile.name, c.url, c.name)"
                >
                  <BookmarkIcon class="size-3.5 shrink-0 text-muted-foreground" />
                  <span class="truncate">{{ c.name }}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator class="my-1 h-px bg-border" />
                <DropdownMenuItem :class="menuItemClass" data-testid="console-menu-add" @select="emit('action', 'bookmark', profile.name)">
                  <BookmarkPlus class="size-3.5 text-muted-foreground" /> Add bookmark
                </DropdownMenuItem>
                <DropdownMenuItem :class="menuItemClass" data-testid="console-menu-manage" @select="emit('action', 'bookmarks', profile.name)">
                  <BookmarkIcon class="size-3.5 text-muted-foreground" /> Manage bookmarks
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenuPortal>
          </DropdownMenuRoot>
          </span>
        </span>

        <span :class="cn('flex', hoverOnly)">
        <DropdownMenuRoot v-if="!outside" v-model:open="menuOpen" :modal="false">
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="icon" :class="iconButton" :aria-label="`More actions for ${profile.name}`" data-testid="profile-menu">
              <Ellipsis class="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <!-- Placed against the row, not the ⋯ button: the highlighted row is what the menu belongs to. -->
            <DropdownMenuContent :reference="rowEl" align="end" :side-offset="6" :class="rowMenuClass" data-testid="profile-menu-content">
              <MenuItems />
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
        </span>
      </div>

      <!-- Calls to action stay visible: without them the row can't open the console at all. -->
      <Button
        v-if="vaultMove"
        variant="outline"
        size="sm"
        class="h-7 text-xs"
        :title="vaultMove.title"
        :data-testid="vaultMove.testid"
        @click="emit('action', vaultMove.action, profile.name)"
      >
        <KeyRound class="size-3.5" /> {{ vaultMove.text ?? "Move to vault" }}
      </Button>
    </div>

    <p v-if="note" class="selectable -mt-0.5 mb-0.5 truncate text-xs text-muted-foreground" :title="note" data-testid="row-note">{{ note }}</p>

    <AgentGrantList
      v-if="grantsOpen"
      :grants="grants ?? []"
      :now="now"
      :profile="profile.name"
      @end="(c, chat) => emit('endGrant', profile.name, c, chat)"
      @details="(id) => emit('agentRequest', id)"
      @empty="grantsHidden = true"
    />

  </li>
  </ContextMenuTrigger>
  <ContextMenuPortal>
    <ContextMenuContent :class="rowMenuClass" data-testid="profile-context-content">
      <MenuItems />
    </ContextMenuContent>
  </ContextMenuPortal>
  </ContextMenuRoot>
</template>
