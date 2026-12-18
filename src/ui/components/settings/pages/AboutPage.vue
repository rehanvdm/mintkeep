<script setup lang="ts">
// Settings → About: version and updates, the data folder (read-only), and links to the docs and to report an issue.
import { computed } from "vue";
import { ExternalLink, FolderOpen, LoaderCircle } from "lucide-vue-next";
import type { AppStore } from "../../../composables/useAppState";
import { formatTime, isMac, shortHome } from "@/lib/utils";
import Button from "../../ui/Button.vue";
import ErrorNote from "../../ui/ErrorNote.vue";
import Switch from "../../ui/Switch.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const settings = computed(() => props.store.state.value!.settings);
const update = computed(() => props.store.state.value!.update);
const { error, attempt } = useAttempt();

const autoUpdate = computed({
  get: () => settings.value.autoUpdate ?? true,
  set: (on: boolean) => void attempt(props.store.saveSettings({ autoUpdate: on })),
});
const updateBusy = computed(() => update.value.status === "checking" || update.value.status === "downloading");
const updateText = computed(() => {
  const u = update.value;
  const at = u.checkedAt ? ` Checked at ${formatTime(u.checkedAt)}.` : "";
  switch (u.status) {
    case "unsupported":
      return `Version ${u.currentVersion}. This build doesn't update itself.`;
    case "checking":
      return "Checking for updates…";
    case "downloading":
      return `Downloading version ${u.version}…`;
    case "ready":
      return `Version ${u.version} is ready. Restarting locks the vault.`;
    case "up-to-date":
      return `Version ${u.currentVersion} is the latest.${at}`;
    case "error":
      return u.message ?? "Couldn't check for updates.";
    default:
      return `Version ${u.currentVersion}.`;
  }
});
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Updates">
      <SettingsRow title="MintKeep" data-testid="settings-updates">
        <template #description>
          <span :class="update.status === 'error' ? 'text-destructive' : ''" data-testid="update-status">{{ updateText }}</span>
        </template>
        <Button v-if="update.status === 'ready'" size="sm" data-testid="update-install" @click="attempt(store.installUpdate())">Restart now</Button>
        <Button
          v-else-if="update.status !== 'unsupported'"
          variant="outline"
          size="sm"
          :disabled="updateBusy"
          data-testid="update-check"
          @click="store.checkForUpdates()"
        >
          <LoaderCircle v-if="updateBusy" class="size-3.5 animate-spin" />
          Check now
        </Button>
      </SettingsRow>
      <SettingsRow v-if="update.status !== 'unsupported'" title="Update automatically" description="Checks and downloads new versions in the background.">
        <Switch v-model="autoUpdate" aria-label="Update automatically" data-testid="settings-auto-update" />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="Data">
      <SettingsRow
        title="Data folder"
        :info="settings.dataDirCustom ? undefined : 'Start the app with MINTKEEP_DATA_DIR set to use another folder.'"
        data-testid="settings-data-dir"
      >
        <template #description>
          <span class="selectable block truncate font-mono text-xs" :title="settings.dataDir" data-testid="data-dir-path">{{ shortHome(settings.dataDir) }}</span>
          <span v-if="settings.dataDirCustom" class="block" data-testid="data-dir-custom">Set by <span class="font-mono text-xs">MINTKEEP_DATA_DIR</span>.</span>
        </template>
        <Button variant="outline" size="sm" data-testid="data-dir-open" @click="attempt(store.openDataFolder())">
          <FolderOpen class="size-3.5" /> {{ isMac ? "Show in Finder" : "Open folder" }}
        </Button>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="Help">
      <SettingsRow title="Documentation" description="How MintKeep works, security, agents and the CLI.">
        <Button variant="outline" size="sm" aria-label="Read the docs on mintkeep.dev" data-testid="open-docs" @click="attempt(store.openLink('docs'))">
          Open docs <ExternalLink class="size-3" />
        </Button>
      </SettingsRow>
      <SettingsRow title="Submit an issue" description="Report a bug or ask for a feature on GitHub.">
        <Button variant="outline" size="sm" aria-label="Submit an issue on GitHub" data-testid="submit-issue" @click="attempt(store.openLink('new-issue'))">
          Open GitHub <ExternalLink class="size-3" />
        </Button>
      </SettingsRow>
    </SettingsSection>

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
  </div>
</template>
