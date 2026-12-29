<script setup lang="ts">
import { computed } from "vue";
import type { AppStore } from "../../composables/useAppState";
import AgentDialog from "./AgentDialog.vue";
import MfaDialog from "./MfaDialog.vue";
import ToolDialog from "./ToolDialog.vue";
import UnlockDialog from "./UnlockDialog.vue";

const props = defineProps<{ store: AppStore }>();
const manual = defineModel<boolean>("unlock", { default: false });

const prompt = computed(() => props.store.state.value?.prompts[0]);
const unlockPrompt = computed(() => (prompt.value?.kind === "unlock" ? prompt.value : undefined));
const unlockOpen = computed(() => Boolean(unlockPrompt.value) || (manual.value && !prompt.value));

function cancel() {
  manual.value = false;
  if (prompt.value) void props.store.cancelPrompt(prompt.value.id);
}
</script>

<template>
  <UnlockDialog :open="unlockOpen" :store="store" :prompt="unlockPrompt" @cancel="cancel" @unlocked="manual = false" />
  <MfaDialog :store="store" :prompt="prompt?.kind === 'mfa' ? prompt : undefined" @cancel="cancel" />
  <AgentDialog :store="store" :prompt="prompt?.kind === 'agent' ? prompt : undefined" @cancel="cancel" />
  <ToolDialog :store="store" :prompt="prompt?.kind === 'tool' ? prompt : undefined" @cancel="cancel" />
</template>
