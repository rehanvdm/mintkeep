<script setup lang="ts">
import type { AppStore } from "../../composables/useAppState";
import Checkbox from "../ui/Checkbox.vue";
import CopyKeyButton from "./CopyKeyButton.vue";

const saved = defineModel<boolean>("saved", { default: false });
defineProps<{ store: AppStore; vaultKey: string; problem?: string }>();
</script>

<template>
  <div class="space-y-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-[13px]" data-testid="vault-key-new-panel">
    <div class="flex items-center gap-2">
      <code class="selectable min-w-0 flex-1 break-all font-mono text-xs" data-testid="vault-key-value">{{ vaultKey }}</code>
      <CopyKeyButton :store="store" :vault-key="vaultKey" data-testid="vault-key-copy" />
    </div>
    <label class="flex items-center gap-2">
      <Checkbox v-model="saved" data-testid="vault-key-saved" />
      I saved my vault key
    </label>
    <span v-if="problem" class="block text-xs text-destructive">{{ problem }}</span>
  </div>
</template>
