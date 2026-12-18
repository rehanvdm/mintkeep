<script setup lang="ts">
import { computed } from "vue";
import { Globe } from "lucide-vue-next";
import { opensInFirefox, type ConsoleBrowserChoice } from "../../../../shared/settings";
import type { AppStore } from "../../../composables/useAppState";
import FirefoxSteps from "../../FirefoxSteps.vue";
import FirefoxLogo from "../../icons/FirefoxLogo.vue";
import Button from "../../ui/Button.vue";
import ErrorNote from "../../ui/ErrorNote.vue";
import PathSetting from "../PathSetting.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const { error, attempt } = useAttempt();
const settings = computed(() => props.store.state.value!.settings);
const inFirefox = computed(() => opensInFirefox(settings.value));
const applyFirefox = (firefox: string) => props.store.setTools({ firefox });
const choose = (consoleBrowser: ConsoleBrowserChoice) => attempt(props.store.saveSettings({ consoleBrowser }));
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Console">
      <SettingsRow title="Opens in" data-testid="console-browser">
        <template #description>
          <span data-testid="firefox-status">
            <template v-if="inFirefox && settings.consoleBrowser === 'firefox-plain'">Firefox, without containers. It holds one AWS console sign-in at a time.</template>
            <template v-else-if="inFirefox">Firefox, one container per profile, so accounts sit side by side.</template>
            <template v-else-if="settings.consoleBrowser === 'default'">Your default browser. It holds one AWS console sign-in at a time. Firefox is recommended: each profile gets its own container.</template>
            <template v-else>Not chosen yet. MintKeep asks when you open a console. Firefox is recommended: each profile gets its own container.</template>
          </span>
        </template>
        <FirefoxLogo v-if="inFirefox" class="size-5" />
        <Globe v-else class="size-5 text-muted-foreground" />
        <Button v-if="settings.consoleBrowser !== 'default'" variant="outline" size="sm" data-testid="use-default-browser" @click="choose('default')">Use default browser</Button>
        <Button v-else-if="settings.firefoxPath" variant="outline" size="sm" :disabled="store.firefoxCheck.value.checking" data-testid="use-firefox" @click="store.checkFirefox()">Use Firefox</Button>
        <template v-if="error" #below>
          <ErrorNote data-testid="console-browser-error">{{ error }}</ErrorNote>
        </template>
      </SettingsRow>
      <PathSetting id="firefox" title="Firefox" :saved="settings.firefoxSetting ?? ''" purpose="firefox" :store="store" :apply="applyFirefox" />
    </SettingsSection>

    <SettingsSection title="Set up Firefox" data-testid="firefox-addons">
      <FirefoxSteps :store="store" @plain="choose('firefox-plain')" />
    </SettingsSection>
  </div>
</template>
