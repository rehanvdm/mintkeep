<script setup lang="ts">
// Changes apply at once. SSO sessions and the vault live only here.
import { computed, type Component } from "vue";
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { Bookmark, Cloud, Globe, History, Info, LogIn, Plug, Settings2, ShieldCheck, SlidersHorizontal, SquareTerminal, X } from "lucide-vue-next";
import { LockClosed } from "./icons/locks";
import type { Bookmark as BookmarkItem, ImportSource } from "../../shared/types";
import type { AppStore } from "../composables/useAppState";
import { cn } from "@/lib/utils";
import AboutPage from "./settings/pages/AboutPage.vue";
import AgentActivityPage from "./settings/pages/AgentActivityPage.vue";
import AgentGeneralPage from "./settings/pages/AgentGeneralPage.vue";
import AgentPermissionsPage from "./settings/pages/AgentPermissionsPage.vue";
import AgentSetupPage from "./settings/pages/AgentSetupPage.vue";
import AwsPage from "./settings/pages/AwsPage.vue";
import BookmarksPage from "./settings/pages/BookmarksPage.vue";
import BrowserPage from "./settings/pages/BrowserPage.vue";
import GeneralPage from "./settings/pages/GeneralPage.vue";
import SsoPage from "./settings/pages/SsoPage.vue";
import TerminalPage from "./settings/pages/TerminalPage.vue";
import VaultPage from "./settings/pages/VaultPage.vue";
import type { SettingsPage } from "./settings/pages";
import Button from "./ui/Button.vue";

const open = defineModel<boolean>("open", { default: false });
/** Kept between openings. */
const page = defineModel<SettingsPage>("page", { default: "general" });
/** `requestFocus`: a Requests line to show. */
const props = defineProps<{ store: AppStore; requestFocus?: string }>();
/** App owns these dialogs: they open on top of Settings. */
const emit = defineEmits<{ unlock: []; changePassword: []; showVaultKey: []; changeVaultKey: []; editSession: [session: string]; moveSso: [session: string]; moveLegacySso: [profile: string]; addBookmark: []; editBookmark: [bookmark: BookmarkItem]; importTool: [source: ImportSource]; importLegacy: [] }>();

const state = computed(() => props.store.state.value);

interface NavItem {
  id: SettingsPage;
  label: string;
  icon: Component;
  /** Shows an amber dot. */
  attention?: boolean;
}
/** `crumb`: the group's name goes in the title too ("Agents / Permissions"). */
const nav = computed<{ label?: string; crumb?: boolean; items: NavItem[] }[]>(() => {
  const s = state.value;
  return [
    { label: "Settings", items: [{ id: "general", label: "General", icon: Settings2, attention: Boolean(s?.settings.hotkeyProblem) }] },
    {
      label: "AWS",
      items: [
        { id: "aws", label: "CLI & files", icon: Cloud, attention: s ? s.cli.status !== "ok" : false },
        { id: "sso", label: "SSO sessions", icon: LogIn },
        { id: "vault", label: "Vault", icon: LockClosed },
        { id: "bookmarks", label: "Bookmarks", icon: Bookmark },
      ],
    },
    {
      label: "Agents",
      crumb: true,
      items: [
        { id: "agent-general", label: "General", icon: SlidersHorizontal, attention: s ? !s.settings.guardHook : false },
        { id: "agent-setup", label: "Setup", icon: Plug },
        { id: "agent-permissions", label: "Permissions", icon: ShieldCheck },
        { id: "agent-activity", label: "Activity", icon: History },
      ],
    },
    {
      label: "Apps",
      items: [
        { id: "browser", label: "Browser", icon: Globe },
        { id: "terminal", label: "Terminal", icon: SquareTerminal },
      ],
    },
  ];
});
const vaultPages: SettingsPage[] = ["aws", "vault", "agent-general", "agent-permissions", "browser", "terminal"];
const about = computed<NavItem>(() => ({ id: "about", label: "About", icon: Info, attention: state.value?.update.status === "ready" }));
const current = computed(() => [...nav.value.flatMap((g) => g.items), about.value].find((i) => i.id === page.value)!);
const crumb = computed(() => nav.value.find((g) => g.crumb && g.items.some((i) => i.id === page.value))?.label);

/** Clicking a toast isn't "outside": keep the dialog open. */
function keepOpenForToasts(e: Event) {
  if ((e.target as Element | null)?.closest?.("[data-toaster]")) e.preventDefault();
}
const itemClass = (id: SettingsPage) =>
  cn(
    "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40 max-sm:justify-center max-sm:px-0",
    page.value === id && "bg-accent font-medium text-foreground",
  );
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-black/25 data-[state=open]:animate-in data-[state=open]:fade-in-0 dark:bg-black/50" />
      <DialogContent
        class="fixed inset-0 z-50 m-auto flex h-[min(640px,calc(100vh-48px))] w-[min(880px,calc(100vw-32px))] overflow-hidden rounded-xl border bg-background text-foreground shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]"
        data-testid="settings-dialog"
        @interact-outside="keepOpenForToasts"
      >
        <nav class="flex w-48 shrink-0 flex-col gap-0.5 border-r p-2 max-sm:w-12" aria-label="Settings pages" data-testid="settings-nav">
          <template v-for="(group, gi) in nav" :key="gi">
            <p v-if="group.label" :class="cn('px-2.5 pb-1 text-xs text-muted-foreground max-sm:hidden', gi === 0 ? 'pt-1' : 'pt-4')">{{ group.label }}</p>
            <button
              v-for="item in group.items"
              :key="item.id"
              :class="itemClass(item.id)"
              :aria-current="page === item.id ? 'page' : undefined"
              :title="item.label"
              :aria-label="item.label"
              :data-testid="`settings-nav-${item.id}`"
              @click="page = item.id"
            >
              <component :is="item.icon" class="size-4 shrink-0" />
              <span class="truncate max-sm:hidden">{{ item.label }}</span>
              <span v-if="item.attention" class="ml-auto size-1.5 shrink-0 rounded-full bg-amber-500 max-sm:hidden" data-testid="settings-nav-attention" />
            </button>
          </template>
          <button
            :class="cn(itemClass('about'), 'mt-auto')"
            :aria-current="page === 'about' ? 'page' : undefined"
            title="About"
            aria-label="About"
            data-testid="settings-nav-about"
            @click="page = 'about'"
          >
            <Info class="size-4 shrink-0" />
            <span class="max-sm:hidden">About</span>
            <span v-if="about.attention" class="ml-auto size-1.5 shrink-0 rounded-full bg-brand max-sm:hidden" data-testid="settings-nav-attention" />
          </button>
        </nav>

        <div class="flex min-w-0 flex-1 flex-col">
          <header class="flex h-13 shrink-0 items-center gap-2 border-b pr-3 pl-6">
            <DialogTitle class="text-[14px] font-normal text-muted-foreground">Settings</DialogTitle>
            <span class="text-muted-foreground" aria-hidden="true">/</span>
            <template v-if="crumb">
              <span class="text-[14px] text-muted-foreground">{{ crumb }}</span>
              <span class="text-muted-foreground" aria-hidden="true">/</span>
            </template>
            <span class="text-[14px] font-medium" data-testid="settings-page-title">{{ current.label }}</span>
            <DialogDescription class="sr-only">Settings: {{ crumb ? `${crumb}, ` : "" }}{{ current.label }}</DialogDescription>
            <DialogClose class="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Close" data-testid="modal-close">
              <X class="size-4" />
            </DialogClose>
          </header>
          <div v-if="state" class="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8" :data-page="page" data-testid="settings-page">
            <div
              v-if="vaultPages.includes(page) && !state.agents.security"
              class="mb-5 flex items-center gap-3 rounded-lg border px-3 py-2 text-[13px]"
              data-testid="settings-locked"
            >
              <LockClosed class="size-4 shrink-0 text-muted-foreground" />
              <p class="min-w-0 flex-1 text-muted-foreground">Some of these settings are in the vault. Until you unlock it, this page shows their defaults.</p>
              <Button size="sm" variant="outline" data-testid="settings-locked-unlock" @click="emit('unlock')">Unlock</Button>
            </div>
            <GeneralPage v-if="page === 'general'" :store="store" @import-tool="(s) => emit('importTool', s)" @import-legacy="emit('importLegacy')" />
            <AwsPage v-else-if="page === 'aws'" :store="store" />
            <SsoPage
              v-else-if="page === 'sso'"
              :store="store"
              @edit-session="(s) => emit('editSession', s)"
              @move-sso="(s) => emit('moveSso', s)"
              @move-legacy-sso="(p) => emit('moveLegacySso', p)"
            />
            <VaultPage
              v-else-if="page === 'vault'"
              :store="store"
              @unlock="emit('unlock')"
              @change-password="emit('changePassword')"
              @show-key="emit('showVaultKey')"
              @change-key="emit('changeVaultKey')"
            />
            <BookmarksPage v-else-if="page === 'bookmarks'" :store="store" @add="emit('addBookmark')" @edit="(b) => emit('editBookmark', b)" />
            <AgentGeneralPage v-else-if="page === 'agent-general'" :store="store" />
            <AgentSetupPage v-else-if="page === 'agent-setup'" :store="store" />
            <AgentPermissionsPage v-else-if="page === 'agent-permissions'" :store="store" />
            <AgentActivityPage v-else-if="page === 'agent-activity'" :store="store" :focus="requestFocus" />
            <BrowserPage v-else-if="page === 'browser'" :store="store" />
            <TerminalPage v-else-if="page === 'terminal'" :store="store" />
            <AboutPage v-else :store="store" />
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
