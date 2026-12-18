<script setup lang="ts">
// Shown before the first console opens, and again when the container add-on stops working.
import { computed } from "vue";
import { opensInFirefox, type ConsoleBrowserChoice } from "../../shared/settings";
import type { AppStore } from "../composables/useAppState";
import Button from "./ui/Button.vue";
import ErrorNote from "./ui/ErrorNote.vue";
import Modal from "./ui/Modal.vue";
import FirefoxSteps from "./FirefoxSteps.vue";
import { useAttempt } from "./settings/useAttempt";

const props = defineProps<{ store: AppStore }>();
const pending = props.store.firefoxSetup;
const { error, attempt } = useAttempt();
const ready = computed(() => Boolean(props.store.state.value && opensInFirefox(props.store.state.value.settings)));

function close() {
  error.value = undefined;
  pending.value = undefined;
}
function openConsole() {
  const open = pending.value;
  close();
  void open?.();
}
async function choose(consoleBrowser: ConsoleBrowserChoice) {
  if ((await attempt(props.store.saveSettings({ consoleBrowser }))).ok) openConsole();
}
</script>

<template>
  <Modal
    :open="Boolean(pending)"
    title="Set up Firefox for the AWS console"
    description="Firefox is the recommended browser. Each profile signs in to its own container, so more than one AWS account can be open at the same time."
    class="w-[min(580px,calc(100vw-32px))]"
    persistent
    data-testid="firefox-setup-dialog"
    @update:open="(o) => !o && close()"
  >
    <div class="rounded-lg border bg-card shadow-xs">
      <FirefoxSteps :store="store" @plain="choose('firefox-plain')" />
    </div>
    <p class="mt-3 text-[13px] text-muted-foreground" data-testid="firefox-current-browser">
      Your default browser holds one AWS console sign-in at a time. Each new sign-in replaces the last one. You can change your choice in
      <span class="font-medium whitespace-nowrap text-foreground">Settings → Browser</span>.
    </p>
    <ErrorNote v-if="error" class="mt-3" data-testid="firefox-setup-error">{{ error }}</ErrorNote>
    <template #footer>
      <Button variant="outline" data-testid="firefox-use-default" @click="choose('default')">Use default browser</Button>
      <Button class="ml-auto" :disabled="!ready" data-testid="firefox-open-console" @click="openConsole">Open console</Button>
    </template>
  </Modal>
</template>
