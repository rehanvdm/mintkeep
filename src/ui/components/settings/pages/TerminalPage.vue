<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ENV_SHELLS, type EnvShell } from "../../../../shared/envVars";
import { TERMINAL_PLACEHOLDER, type TerminalChoice } from "../../../../shared/terminal";
import type { AppStore } from "../../../composables/useAppState";
import Button from "../../ui/Button.vue";
import ErrorNote from "../../ui/ErrorNote.vue";
import Input from "../../ui/Input.vue";
import NativeSelect from "../../ui/NativeSelect.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const settings = computed(() => props.store.state.value!.settings);
const { error, attempt, reverted } = useAttempt();

const terminalPick = ref<TerminalChoice>(settings.value.terminal ?? "auto");
const terminalCommand = ref(settings.value.terminalCommand ?? "");
// The vault keeps it: known after the first unlock of a run.
watch(
  () => settings.value.terminalCommand,
  (saved) => (terminalCommand.value = saved ?? ""),
);
const terminalOptions = computed(() =>
  settings.value.terminals.map((t) => ({ value: t.id, label: t.found ? t.label : `${t.label} (not installed)`, disabled: !t.found })),
);
watch(terminalPick, async (pick) => {
  if (pick === (settings.value.terminal ?? "auto")) return;
  if (pick === "custom" && !settings.value.terminalCommand) return;
  const r = await attempt(props.store.saveSettings({ terminal: pick }));
  if (!r.ok) terminalPick.value = settings.value.terminal ?? "auto";
});
const commandDirty = computed(() => terminalCommand.value.trim() !== (settings.value.terminalCommand ?? "") || settings.value.terminal !== "custom");
const saveCommand = () => void attempt(props.store.saveSettings({ terminal: "custom", terminalCommand: terminalCommand.value }));

const SHELL_OPTIONS = ENV_SHELLS.map((s) => ({ value: s.id, label: s.label }));
const envShell = computed({
  get: () => settings.value.envShell ?? "posix",
  set: (shell: EnvShell) => void attempt(props.store.saveSettings({ envShell: shell })),
});
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Terminal">
      <SettingsRow title="CLI button opens" description="A new window with the profile's temporary credentials." data-testid="settings-terminal">
        <NativeSelect :key="reverted" v-model="terminalPick" :options="terminalOptions" class="w-48" aria-label="CLI button opens" data-testid="settings-terminal-choice" />
        <template v-if="terminalPick === 'custom'" #below>
          <form class="flex items-start gap-2" @submit.prevent="saveCommand">
            <div class="min-w-0 flex-1">
              <Input
                v-model="terminalCommand"
                :placeholder="`e.g. foot -e ${TERMINAL_PLACEHOLDER}`"
                spellcheck="false"
                autocomplete="off"
                class="font-mono text-xs"
                aria-label="Terminal command"
                data-testid="settings-terminal-command"
              />
              <p class="mt-1 text-xs text-muted-foreground">
                <span class="selectable font-mono">{{ TERMINAL_PLACEHOLDER }}</span> is replaced by the command that sets up the shell.
              </p>
            </div>
            <Button type="submit" size="sm" :disabled="!commandDirty" data-testid="settings-terminal-save">Save</Button>
          </form>
        </template>
      </SettingsRow>
      <SettingsRow title="Copy env vars as" description="From a profile's ⋯ menu, ready to paste.">
        <NativeSelect :key="reverted" v-model="envShell" :options="SHELL_OPTIONS" class="w-48" aria-label="Copy env vars as" data-testid="settings-env-shell" />
      </SettingsRow>
    </SettingsSection>

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
  </div>
</template>
