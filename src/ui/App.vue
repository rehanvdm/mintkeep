<script setup lang="ts">
import logo from "./assets/logo.png";
import { computed, onMounted, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from "reka-ui";
import { Bookmark as BookmarkIcon, BookmarkPlus, ChevronDown, CircleArrowUp, FolderPlus, Plus, UserPlus, Search, Settings, SquareTerminal, TriangleAlert } from "lucide-vue-next";
import type { AppMode, Bookmark, ImportSource } from "../shared/types";
import type { PaletteCommandId } from "../shared/palette";
import { importLabel, withImportRows } from "../shared/imports";
import { NO_ORGANISATION, type Organisation } from "../shared/profileListing";
import { opensInFirefox } from "../shared/settings";
import { blockedRequests } from "../shared/agents";
import type { ServiceId } from "../shared/tools";
import { useApi } from "./api";
import { profileColours } from "../core/meta";
import { useAppState } from "./composables/useAppState";
import { useGroupDialog } from "./composables/useGroupDialog";
import { useConsoleLinkOffer } from "./composables/useConsoleLinkOffer";
import { useWindowFocus } from "./composables/useWindowFocus";
import { cn, isMac, plural } from "./lib/utils";
import { useNow } from "./composables/useNow";
import GroupDialog from "./components/GroupDialog.vue";
import CliNotice from "./components/CliNotice.vue";
import CommandPalette from "./components/CommandPalette.vue";
import EmptyState from "./components/EmptyState.vue";
import ProfileList from "./components/ProfileList.vue";
import AddProfilesDialog from "./components/sso/AddProfilesDialog.vue";
import SsoSessionDialog from "./components/sso/SsoSessionDialog.vue";
import SsoSwitchDialog from "./components/sso/SsoSwitchDialog.vue";
import Toaster from "./components/Toaster.vue";
import WarningsNotice from "./components/WarningsNotice.vue";
import AccessKeysDialog from "./components/vault/AccessKeysDialog.vue";
import PromptHost from "./components/vault/PromptHost.vue";
import RoleProfileDialog from "./components/vault/RoleProfileDialog.vue";
import ChangePasswordDialog from "./components/vault/ChangePasswordDialog.vue";
import ChangeVaultKeyDialog from "./components/vault/ChangeVaultKeyDialog.vue";
import ShowVaultKeyDialog from "./components/vault/ShowVaultKeyDialog.vue";
import VaultButton from "./components/vault/VaultButton.vue";
import VaultSetupDialog from "./components/vault/VaultSetupDialog.vue";
import ImportKeysDialog from "./components/vault/ImportKeysDialog.vue";
import MoveRoleDialog from "./components/vault/MoveRoleDialog.vue";
import MoveSsoDialog from "./components/vault/MoveSsoDialog.vue";
import { showToast } from "./composables/toasts";
import BackupsDeleteDialog from "./components/vault/BackupsDeleteDialog.vue";
import BackupsNotice from "./components/vault/BackupsNotice.vue";
import AgentBlockedNotice from "./components/AgentBlockedNotice.vue";
import RememberedNotice from "./components/vault/RememberedNotice.vue";
import ProfileDeleteDialog from "./components/ProfileDeleteDialog.vue";
import ProfileEditDialog, { type EditMode } from "./components/ProfileEditDialog.vue";
import AccountNameDialog from "./components/AccountNameDialog.vue";
import FirefoxSetupDialog from "./components/FirefoxSetupDialog.vue";
import type { ProfileAction } from "./components/ProfileRow.vue";
import BookmarkDialog, { type BookmarkDraft } from "./components/bookmarks/BookmarkDialog.vue";
import ClipboardNotice from "./components/bookmarks/ClipboardNotice.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import ConnectToolDialog from "./components/tools/ConnectToolDialog.vue";
import ToolsView from "./components/tools/ToolsView.vue";
import type { SettingsPage } from "./components/settings/pages";
import ImportLegacyDialog from "./components/legacy/ImportLegacyDialog.vue";
import LegacyNotice from "./components/legacy/LegacyNotice.vue";
import ImportDialog from "./components/imports/ImportDialog.vue";
import ImportHideDialog from "./components/imports/ImportHideDialog.vue";
import ImportNotice from "./components/imports/ImportNotice.vue";
import Button from "./components/ui/Button.vue";
import TitleTooltips from "./components/ui/TitleTooltips.vue";
import Kbd from "./components/ui/Kbd.vue";
import { menuClass, menuItemClass } from "./components/ui/menu";

const api = useApi();
const store = useAppState(api);
const { state, loading, loadError, opening, starting, refresh, openConsole } = store;
const now = useNow();

const VIEWS = [
  { id: "aws", label: "AWS" },
  { id: "tools", label: "CLI tools" },
] as const;
const view = ref<(typeof VIEWS)[number]["id"]>("aws");
const connectOpen = ref(false);
const connectService = ref<ServiceId>("github");
function connectTool(service: ServiceId) {
  view.value = "tools";
  connectService.value = service;
  connectOpen.value = true;
}
/** Only a Mac can run the CLI tools. An old Mac shows why it can't. */
const hasTools = computed(() => isMac || !state.value?.tools.unsupported);
/** A service refused its login. */
const toolsAttention = computed(() => Object.values(state.value?.tools.logins ?? {}).some((l) => l.refused));

const addOpen = ref(false);
const editOpen = ref(false);
const editSession = ref<string>();
const editing = computed(() => state.value?.ssoSessions.find((s) => s.name === editSession.value));
const keysOpen = ref(false);
const roleOpen = ref(false);
const unlockOpen = ref(false);
const passwordOpen = ref(false);
const showKeyOpen = ref(false);
const changeKeyOpen = ref(false);
const importOpen = ref(false);
const backupsDeleteOpen = ref(false);
const deleteOpen = ref(false);
const moveRoleOpen = ref(false);
const moveSsoOpen = ref(false);
const moveSsoSession = ref<string>();
/** undefined when opened from Settings. */
const moveSsoProfile = ref<string>();
function openMoveSso(session: string | undefined, profile?: string) {
  moveSsoSession.value = session;
  moveSsoProfile.value = profile;
  moveSsoOpen.value = true;
}
/** An old-format SSO profile switches to an `[sso-session]` first. */
async function moveSso(profile: string) {
  const session = actionTarget.value?.ssoSession;
  return session ? openMoveSso(session, profile) : moveLegacySso(profile);
}
async function moveLegacySso(profile: string) {
  const r = await store.switchForMove(profile);
  if (r.ok) openMoveSso(r.session, profile);
  else if (r.code !== "cancelled") showToast({ kind: "error", title: "Couldn't switch to the new SSO format", description: r.message });
}
function ssoMoved(session: string, signedIn: boolean) {
  showToast(
    signedIn
      ? { kind: "info", title: `${session} is in the vault`, description: "Its profiles get their credentials through MintKeep." }
      : {
          kind: "info",
          title: `${session} is in the vault`,
          description: "Sign in from MintKeep to use its profiles.",
          action: { label: "Sign in", run: () => void store.ssoLogin({ session }) },
        },
  );
}
const actionProfile = ref<string>();
const actionTarget = computed(() => state.value?.profiles.find((p) => p.name === actionProfile.value));

const settingsOpen = ref(false);
const settingsPage = ref<SettingsPage>("general");
function openSettings(page?: SettingsPage) {
  if (page) settingsPage.value = page;
  settingsOpen.value = true;
}
/** Cleared when Settings closes. */
const requestFocus = ref<string>();
function openAgentRequest(id: string | undefined) {
  requestFocus.value = id;
  openSettings("agent-activity");
}
const blockedAgents = computed(() => blockedRequests(state.value?.agents.requests ?? []));
function reviewBlocked(id: string) {
  openAgentRequest(id);
  void store.seenAgentRequests([id]);
}
watch(settingsOpen, (open) => {
  if (!open) requestFocus.value = undefined;
});
const legacyOpen = ref(false);
const importSource = ref<ImportSource>("aws-vault");
const importToolOpen = ref(false);
/** undefined = all the tool's profiles. */
const importProfile = ref<string>();
function openImport(source: ImportSource, profile?: string) {
  importSource.value = source;
  importProfile.value = profile;
  importToolOpen.value = true;
}
/** Ask first: the notice goes for good. */
const importHideOpen = ref(false);
const importHideSource = ref<ImportSource | "cloudglance">("cloudglance");
function askHideImport(source: ImportSource | "cloudglance") {
  importHideSource.value = source;
  importHideOpen.value = true;
}
const importHideFrom = computed(() => (importHideSource.value === "cloudglance" ? "CloudGlance" : importLabel(importHideSource.value)));
function hideImport() {
  const source = importHideSource.value;
  void (source === "cloudglance" ? store.dismissLegacy() : store.dismissImport(source));
}
const showLegacy = computed(() => {
  const l = state.value?.legacy;
  return Boolean(l && !l.dismissed && (l.profiles.length || l.bookmarks));
});
const bookmarkOpen = ref(false);
const bookmarkDraft = ref<BookmarkDraft>();
function editBookmark(draft: BookmarkDraft) {
  bookmarkDraft.value = draft;
  bookmarkOpen.value = true;
}

const profileEditOpen = ref(false);
const accountNameOpen = ref(false);
const profileEditMode = ref<EditMode>("edit");
function editProfile(mode: EditMode = "edit") {
  profileEditMode.value = mode;
  profileEditOpen.value = true;
}
const PROFILE_ACTIONS: Record<ProfileAction, (name: string) => void> = {
  edit: () => editProfile(),
  start: (name) => void store.startSession(name),
  stop: (name) => void store.stopSession(name),
  signout: (name) => void store.signOutConsole(name),
  import: () => (importOpen.value = true),
  delete: () => (deleteOpen.value = true),
  bookmark: (name) => editBookmark({ profile: name }),
  bookmarks: () => openSettings("bookmarks"),
  duplicate: () => editProfile("duplicate"),
  env: (name) => void store.copyEnvVars(name),
  terminal: (name) => void store.openTerminal(name),
  legacy: () => (legacyOpen.value = true),
  "name-account": () => (accountNameOpen.value = true),
  "move-role": () => (moveRoleOpen.value = true),
  "move-sso": (name) => void moveSso(name),
  "import-tool": (name) => {
    const from = listed.value.find((p) => p.name === name)?.importFrom;
    if (from) openImport(from, name);
  },
};
/** The IAM user still has plain keys and moves first, then this role's dialog opens. */
const roleAfterImport = ref<string>();
function moveSourceFirst(source: string, role: string) {
  roleAfterImport.value = role;
  actionProfile.value = source;
  importOpen.value = true;
}
function afterImport() {
  if (!roleAfterImport.value) return;
  actionProfile.value = roleAfterImport.value;
  moveRoleOpen.value = true;
}
watch(importOpen, (o) => {
  if (!o) roleAfterImport.value = undefined;
});
function profileAction(action: ProfileAction, name: string) {
  actionProfile.value = name;
  PROFILE_ACTIONS[action](name);
}

const org = computed<Organisation>(() => state.value ?? NO_ORGANISATION);
const colours = computed(() => profileColours({ profiles: org.value.profileMeta }));
const groupDialog = useGroupDialog(store, computed(() => org.value.groups));
function moveToGroup(name: string, group: string | null) {
  if (group === "new") groupDialog.create((g) => void store.moveToGroup(name, g.id));
  else void store.moveToGroup(name, group);
}

/** Vault profiles can't work from a terminal without the `mintkeep` command. */
const needsCliTool = computed(() => Boolean(state.value && vaultProfileCount.value > 0 && !state.value.cliTool.installed));

function chooseMethod(method: "keys" | "role" | "duplicate") {
  if (method === "duplicate") return editProfile("pick-source");
  (method === "keys" ? keysOpen : roleOpen).value = true;
}
function openEdit(session: string) {
  editSession.value = session;
  editOpen.value = true;
}

const paletteOpen = ref(false);
function openPalette() {
  paletteOpen.value = true;
}

const bookmarks = computed<Bookmark[]>(() => state.value?.bookmarks ?? []);
const { offer: clipboardOffer, dismiss: dismissClipboard } = useConsoleLinkOffer(api, store, bookmarks, (url) => editBookmark({ url }));

const profiles = computed(() => state.value?.profiles ?? []);
/** Includes Leapp's profiles waiting to be imported. Search and agents see only the AWS files. */
const listed = computed(() => withImportRows(profiles.value, state.value?.importProfiles ?? []));
const vaultProfileCount = computed(() => profiles.value.filter((p) => p.vault).length);
const MODE_LABEL: Record<AppMode, string> = { mock: "Mock data", fixture: "Fixture mode", real: "" };
const modeLabel = computed(() => (state.value ? MODE_LABEL[state.value.mode] : ""));
const liveSessions = computed(() => (state.value?.sessions ?? []).filter((s) => Date.parse(s.expiresAt) > now.value).map((s) => s.profile));
function paletteCommand(id: PaletteCommandId) {
  if (id === "bookmarks") openSettings("bookmarks");
  else if (id === "tools") view.value = "tools";
  else if (liveSessions.value.length) void store.stopSessions(liveSessions.value);
}

onMounted(async () => {
  await refresh();
  void api.ready();
});

api.onChange((e) => {
  if (e.show === "palette" && !paletteOpen.value) openPalette();
  if (e.show?.startsWith("connect:")) connectTool(e.show.slice("connect:".length) as ServiceId);
  if (e.show === "unlock" && state.value?.vault.status === "locked") unlockOpen.value = true;
});

// Picks up edits made in a terminal.
useWindowFocus(api, () => void refresh());

useEventListener(window, "keydown", (e: KeyboardEvent) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (paletteOpen.value) paletteOpen.value = false;
    else openPalette();
    return;
  }
  // Reloads the profiles, never the web view.
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "r") {
    e.preventDefault();
    void refresh();
    return;
  }
  const target = e.target as HTMLElement | null;
  const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
  if (e.key === "/" && !typing && !paletteOpen.value) {
    e.preventDefault();
    openPalette();
  }
});
</script>

<template>
  <div class="flex h-full flex-col">
    <header class="flex h-13 shrink-0 items-center gap-3 border-b bg-card/60 px-4">
      <div class="flex shrink-0 items-center gap-2">
        <img :src="logo" alt="" class="size-7" />
        <span class="font-semibold tracking-tight">MintKeep</span>
        <span v-if="modeLabel" class="rounded border border-dashed px-1.5 py-px text-[11px] text-muted-foreground" data-testid="mode-label">{{ modeLabel }}</span>
        <!-- Never mistake a test copy for the real one. -->
        <span
          v-if="state?.settings.dataDirCustom && state.mode !== 'fixture'"
          class="max-w-40 truncate rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[11px] text-amber-700 dark:text-amber-300"
          :title="`Data folder: ${state.settings.dataDir}`"
          data-testid="data-dir-badge"
        >
          {{ state.settings.dataDir.split(/[\\/]/).filter(Boolean).pop() }}
        </span>
      </div>
      <nav v-if="hasTools" class="flex shrink-0 items-center gap-0.5" aria-label="Views">
        <button
          v-for="v in VIEWS"
          :key="v.id"
          type="button"
          :class="
            cn(
              'relative h-7 rounded-md px-2.5 text-[13px] whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40',
              view === v.id && 'bg-accent font-medium text-foreground',
            )
          "
          :aria-current="view === v.id ? 'page' : undefined"
          :data-testid="`view-${v.id}`"
          @click="view = v.id"
        >
          {{ v.label }}
          <span v-if="v.id === 'tools' && toolsAttention" class="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500" data-testid="view-tools-attention" />
        </button>
      </nav>
      <button
        class="mx-auto flex h-8 w-full max-w-sm min-w-40 items-center gap-2 rounded-md border border-input bg-card pr-1.5 pl-2.5 text-[13px] text-muted-foreground shadow-xs outline-none hover:border-ring/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
        aria-label="Open command palette"
        data-testid="palette-button"
        @click="openPalette()"
      >
        <Search class="size-4 shrink-0" />
        <span class="truncate">Search accounts, profiles, notes…</span>
        <span class="ml-auto flex shrink-0 items-center gap-0.5"><Kbd>{{ isMac ? "⌘" : "Ctrl" }}</Kbd><Kbd>K</Kbd></span>
      </button>
      <div class="flex shrink-0 items-center justify-end gap-1">
        <button
          v-if="state?.update.status === 'ready'"
          class="mr-1 flex h-7 items-center gap-1 rounded-full bg-brand/10 px-2.5 text-xs font-medium whitespace-nowrap text-brand hover:bg-brand/15"
          title="Restart to update (Settings)"
          data-testid="update-ready"
          @click="openSettings('about')"
        >
          <CircleArrowUp class="size-3.5" /> Version {{ state.update.version }} ready
        </button>
        <DropdownMenuRoot :modal="false">
          <DropdownMenuTrigger as-child>
            <Button variant="outline" size="sm" class="ml-1" data-testid="add-profiles">
              <Plus class="size-3.5" /> Add <ChevronDown class="-mr-0.5 size-3.5 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="end"
              :side-offset="4"
              :class="cn(menuClass, 'min-w-52')"
              data-testid="add-menu"
            >
              <DropdownMenuItem :class="cn(menuItemClass, 'gap-2.5')" data-testid="add-menu-profiles" @select="addOpen = true">
                <UserPlus class="size-3.5 text-muted-foreground" />
                <span class="flex flex-col">
                  <span>Profiles…</span>
                  <span class="text-[11px] text-muted-foreground">SSO, access keys or a role</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem :class="cn(menuItemClass, 'gap-2.5')" data-testid="add-menu-group" @select="groupDialog.create()">
                <FolderPlus class="size-3.5 text-muted-foreground" />
                <span class="flex flex-col">
                  <span>Group…</span>
                  <span class="text-[11px] text-muted-foreground">To organise your accounts</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem :class="cn(menuItemClass, 'gap-2.5')" data-testid="add-menu-bookmark" @select="editBookmark({})">
                <BookmarkPlus class="size-3.5 text-muted-foreground" />
                <span class="flex flex-col">
                  <span>Bookmark…</span>
                  <span class="text-[11px] text-muted-foreground">A console page, for one profile or all</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem :class="cn(menuItemClass, 'gap-2.5')" data-testid="add-menu-manage-bookmarks" @select="openSettings('bookmarks')">
                <BookmarkIcon class="size-3.5 text-muted-foreground" />
                <span class="flex flex-col">
                  <span>Manage bookmarks…</span>
                  <span class="text-[11px] text-muted-foreground">Edit, copy or delete them in Settings</span>
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
        <VaultButton
          v-if="state && state.vault.status !== 'none'"
          :vault="state.vault"
          :settings-known="Boolean(state.agents.security)"
          :now="now"
          @unlock="unlockOpen = true"
          @lock="store.lockVault()"
          @settings="openSettings('vault')"
        />
        <Button variant="ghost" size="icon" aria-label="Settings" title="Settings" data-testid="settings-button" @click="openSettings()">
          <Settings class="size-4" />
        </Button>
      </div>
    </header>

    <main class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-4xl space-y-4 px-5 py-5">
        <template v-if="loading">
          <div class="space-y-2" data-testid="loading">
            <div class="h-3 w-40 animate-pulse rounded bg-muted" />
            <div class="divide-y overflow-hidden rounded-lg border bg-card">
              <div v-for="i in 6" :key="i" class="flex h-11 items-center gap-3 px-3">
                <div class="h-3 animate-pulse rounded bg-muted" :style="{ width: `${90 + ((i * 37) % 80)}px` }" />
                <div class="ml-auto h-6 w-20 animate-pulse rounded bg-muted" />
              </div>
            </div>
          </div>
        </template>

        <div v-else-if="loadError" class="mx-auto mt-20 max-w-md text-center" data-testid="load-error">
          <div class="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl border bg-card shadow-xs">
            <TriangleAlert class="size-6 text-destructive" />
          </div>
          <h2 class="text-base font-semibold">Couldn't load your profiles</h2>
          <p class="selectable mt-2 text-[13px] text-muted-foreground">{{ loadError }}</p>
          <Button class="mt-4" variant="outline" @click="refresh()">Try again</Button>
        </div>

        <ToolsView v-else-if="state && view === 'tools'" :store="store" :now="now" @connect="connectTool" @unlock="unlockOpen = true" />

        <template v-else-if="state">
          <CliNotice :cli="state.cli" />
          <AgentBlockedNotice v-if="blockedAgents.length" :requests="blockedAgents" @review="reviewBlocked" @dismiss="store.seenAgentRequests($event)" />
          <ClipboardNotice v-if="clipboardOffer" :url="clipboardOffer" @save="editBookmark({ url: clipboardOffer })" @dismiss="dismissClipboard" />
          <LegacyNotice v-if="showLegacy" :legacy="state.legacy" @import="legacyOpen = true" @dismiss="askHideImport('cloudglance')" />
          <ImportNotice v-for="s in state.imports" :key="s" :source="s" @import="openImport(s)" @dismiss="askHideImport(s)" />
          <BackupsNotice v-if="state.awsBackups.length" :files="state.awsBackups" @delete="backupsDeleteOpen = true" @snooze="store.snoozeAwsBackups()" />
          <RememberedNotice
            v-if="state.agents.reviewDue && state.agents.security"
            :remembered="state.agents.security.remembered"
            @review="openSettings('agent-permissions')"
            @keep="store.reviewedRemembered()"
          />
          <WarningsNotice :warnings="state.warnings" />
          <div
            v-if="needsCliTool"
            class="flex items-center gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[13px]"
            data-testid="cli-tool-notice"
          >
            <SquareTerminal class="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p class="min-w-0 flex-1">
              <span class="font-medium">Install the command-line tool</span>
              <span class="text-muted-foreground"> · the AWS CLI and SDKs need it to use {{ plural(vaultProfileCount, "vault profile", "vault profiles") }}.</span>
            </p>
            <Button variant="outline" size="sm" data-testid="cli-tool-notice-install" @click="store.installCliTool()">Install</Button>
          </div>
          <EmptyState v-if="listed.length === 0" :config-file="state.configFile" @add="addOpen = true" />
          <ProfileList
            v-else
            :profiles="listed"
            :org="org"
            :bookmarks="bookmarks"
            :sessions="state.sessions"
            :sso-sessions="state.ssoSessions"
            :legacy-sso="state.legacySso"
            :opening="opening"
            :starting="starting"
            :firefox="opensInFirefox(state.settings)"
            :grants="state.agents.grants"
            :row-click="state.settings.rowClick"
            @open="openConsole"
            @action="profileAction"
            @group="groupDialog.act"
            @move="moveToGroup"
            @colour="(n, c) => store.setProfileColour(n, c)"
            @copy="(t, w) => store.copyText(t, w)"
            @end-grant="(n, c, chat) => store.endAgentGrant(n, c, chat)"
            @agent-request="openAgentRequest"
            @new-group="groupDialog.create()"
          />
        </template>
      </div>
    </main>

    <CommandPalette
      v-model:open="paletteOpen"
      :profiles="profiles"
      :accounts="state?.accounts ?? {}"
      :profile-meta="state?.profileMeta ?? {}"
      :colours="colours"
      :firefox="Boolean(state && opensInFirefox(state.settings))"
      :bookmarks="bookmarks"
      :recents="state?.recents ?? []"
      :active-sessions="liveSessions.length"
      @open-console="openConsole"
      @open-terminal="store.openTerminal"
      @command="paletteCommand"
    />
    <SettingsDialog
      v-model:open="settingsOpen"
      v-model:page="settingsPage"
      :store="store"
      :request-focus="requestFocus"
      @unlock="unlockOpen = true"
      @change-password="passwordOpen = true"
      @show-vault-key="showKeyOpen = true"
      @change-vault-key="changeKeyOpen = true"
      @edit-session="openEdit"
      @move-sso="(s: string) => openMoveSso(s)"
      @move-legacy-sso="moveLegacySso"
      @add-bookmark="editBookmark({})"
      @edit-bookmark="editBookmark"
      @import-tool="openImport"
      @import-legacy="legacyOpen = true"
    />
    <!-- After Settings: it opens on top of Settings → Bookmarks. -->
    <BookmarkDialog v-model:open="bookmarkOpen" :store="store" :draft="bookmarkDraft" />
    <ImportLegacyDialog v-model:open="legacyOpen" :store="store" />
    <ImportDialog v-model:open="importToolOpen" :store="store" :source="importSource" :profile="importProfile" />
    <ImportHideDialog v-model:open="importHideOpen" :from="importHideFrom" @hide="hideImport" />
    <AddProfilesDialog v-model:open="addOpen" :store="store" @choose="chooseMethod" />
    <AccessKeysDialog v-model:open="keysOpen" :store="store" @back="addOpen = true" />
    <RoleProfileDialog v-model:open="roleOpen" :store="store" @back="addOpen = true" />
    <ImportKeysDialog v-model:open="importOpen" :store="store" :profile="actionTarget" @moved="afterImport" />
    <ProfileEditDialog
      v-model:open="profileEditOpen"
      :store="store"
      :profile="actionTarget"
      :mode="profileEditMode"
      @back="addOpen = true"
      @new-group="(use) => groupDialog.create((g) => use(g.id))"
    />
    <ProfileDeleteDialog v-model:open="deleteOpen" :store="store" :profile="actionTarget" />
    <BackupsDeleteDialog v-model:open="backupsDeleteOpen" :store="store" :files="state?.awsBackups ?? []" />
    <MoveRoleDialog v-model:open="moveRoleOpen" :store="store" :profile="actionTarget" @move-source="moveSourceFirst" />
    <MoveSsoDialog v-model:open="moveSsoOpen" :store="store" :session="moveSsoSession" :profile="moveSsoProfile" @moved="ssoMoved" />
    <AccountNameDialog v-model:open="accountNameOpen" :store="store" :profile="actionTarget" />
    <GroupDialog
      v-model:open="groupDialog.open.value"
      :store="store"
      :group="groupDialog.target.value"
      :mode="groupDialog.mode.value"
      :count="groupDialog.count.value"
      @created="groupDialog.created"
    />
    <ConnectToolDialog v-model:open="connectOpen" :store="store" :service="connectService" />
    <ChangePasswordDialog v-model:open="passwordOpen" :store="store" />
    <ShowVaultKeyDialog v-model:open="showKeyOpen" :store="store" />
    <ChangeVaultKeyDialog v-model:open="changeKeyOpen" :store="store" />
    <VaultSetupDialog :store="store" />
    <FirefoxSetupDialog :store="store" />
    <!-- Last, so a prompt opened by another dialog's action shows on top of it. -->
    <PromptHost v-model:unlock="unlockOpen" :store="store" />
    <SsoSessionDialog v-model:open="editOpen" :store="store" :session="editing" />
    <SsoSwitchDialog :store="store" />
    <Toaster />
    <TitleTooltips />
  </div>
</template>
