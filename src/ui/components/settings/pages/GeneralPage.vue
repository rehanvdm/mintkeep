<script setup lang="ts">
import { computed, ref } from "vue";
import type { AppStore } from "../../../composables/useAppState";
import { isMac } from "@/lib/utils";
import { importLabel } from "../../../../shared/imports";
import { opensInFirefox, type RowClick } from "../../../../shared/settings";
import type { ImportSource } from "../../../../shared/types";
import ErrorNote from "../../ui/ErrorNote.vue";
import NativeSelect from "../../ui/NativeSelect.vue";
import Switch from "../../ui/Switch.vue";
import Button from "../../ui/Button.vue";
import HotkeyInput from "../../HotkeyInput.vue";
import ExportPlainDialog from "../../vault/ExportPlainDialog.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ importTool: [source: ImportSource]; importLegacy: [] }>();
const importSources = computed(() => props.store.state.value!.importSources);
const hasLegacy = computed(() => {
  const { profiles, bookmarks } = props.store.state.value!.legacy;
  return profiles.length > 0 || bookmarks > 0;
});
const settings = computed(() => props.store.state.value!.settings);
const { error, attempt, reverted } = useAttempt();

const openAtLogin = computed({
  get: () => settings.value.openAtLogin ?? false,
  set: (on: boolean) => void attempt(props.store.setOpenAtLogin(on)),
});
const clipboardLinks = computed({
  get: () => settings.value.clipboardLinks ?? true,
  set: (on: boolean) => void attempt(props.store.saveSettings({ clipboardLinks: on })),
});
const rowClickOptions = computed((): { value: RowClick; label: string }[] => [
  { value: "none", label: "Nothing" },
  { value: "terminal", label: "Open a terminal" },
  { value: "console", label: `Open the console in ${opensInFirefox(settings.value) ? "Firefox" : "your browser"}` },
]);
const rowClick = computed({
  get: () => settings.value.rowClick ?? "none",
  set: (rowClick: RowClick) => void attempt(props.store.saveSettings({ rowClick })),
});
const setHotkey = (hotkey: string | null) => void attempt(props.store.saveSettings({ hotkey }));
const exportOpen = ref(false);
</script>

<template>
  <div class="space-y-7">
    <SettingsSection v-if="settings.openAtLogin !== undefined || settings.hotkeySupported" title="Startup">
      <SettingsRow
        v-if="settings.openAtLogin !== undefined"
        title="Open at login"
        data-testid="settings-open-at-login"
      >
        <template #description>
          Starts in the {{ isMac ? "menu bar" : "tray" }} so <span class="font-mono text-xs">credential_process</span> always works.
        </template>
        <Switch v-model="openAtLogin" aria-label="Open at login" data-testid="open-at-login" />
      </SettingsRow>
      <SettingsRow v-if="settings.hotkeySupported" title="Global shortcut" data-testid="settings-hotkey">
        <template #description>
          <span v-if="settings.hotkeyProblem" class="text-amber-600 dark:text-amber-500" data-testid="hotkey-problem">{{ settings.hotkeyProblem }}</span>
          <template v-else>Opens the command palette from any app.</template>
        </template>
        <button
          v-if="settings.hotkey"
          class="text-xs text-muted-foreground hover:text-foreground hover:underline"
          data-testid="hotkey-off"
          @click="setHotkey(null)"
        >
          Turn off
        </button>
        <HotkeyInput :model-value="settings.hotkey" @update:model-value="setHotkey" />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="Profiles">
      <SettingsRow
        title="Click on a row"
        description="Does what one of the row's buttons does."
        data-testid="settings-row-click"
      >
        <NativeSelect :key="reverted" v-model="rowClick" :options="rowClickOptions" class="w-56" aria-label="Click on a row" data-testid="settings-row-click-choice" />
      </SettingsRow>
      <SettingsRow
        title="Export plain AWS files"
        description="Both AWS files as the AWS CLI reads them without MintKeep, keys included."
        info="Use this before you stop using MintKeep. MintKeep writes two new files next to your AWS files and does not change your AWS files."
        data-testid="settings-export-plain"
      >
        <Button size="sm" variant="outline" data-testid="export-plain-open" @click="exportOpen = true">Export…</Button>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection v-if="hasLegacy || importSources.length" title="Import" data-testid="settings-imports">
      <SettingsRow
        v-if="hasLegacy"
        title="Import from CloudGlance"
        description="Moves the old app's keys and bookmarks into MintKeep."
        data-testid="settings-import-legacy"
      >
        <Button size="sm" variant="outline" aria-label="Import from CloudGlance" data-testid="settings-import-legacy-open" @click="emit('importLegacy')">Import…</Button>
      </SettingsRow>
      <SettingsRow
        v-for="s in importSources"
        :key="s"
        :title="`Import from ${importLabel(s)}`"
        description="Moves its profiles and keys into MintKeep."
        data-testid="settings-import"
        :data-source="s"
      >
        <Button size="sm" variant="outline" :aria-label="`Import from ${importLabel(s)}`" data-testid="settings-import-open" @click="emit('importTool', s)">Import…</Button>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title="Bookmarks">
      <SettingsRow
        title="Save links from the clipboard"
        description="Offers to bookmark a copied console link when you come back to the app."
        info="MintKeep reads only AWS console links. It stores nothing until you save it."
      >
        <Switch v-model="clipboardLinks" aria-label="Save links from the clipboard" data-testid="settings-clipboard" />
      </SettingsRow>
    </SettingsSection>

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
    <ExportPlainDialog v-model:open="exportOpen" :store="store" />
  </div>
</template>
