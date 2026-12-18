<script setup lang="ts">
// For when the OS vault doesn't have the key (new computer, keychain reset).
import Input from "../ui/Input.vue";

const key = defineModel<string>({ default: "" });
defineProps<{ problem?: string }>();
</script>

<template>
  <label class="block">
    <span class="text-[13px] font-medium">Vault key</span>
    <Input
      v-model="key"
      class="mt-1.5 font-mono text-xs"
      placeholder="mintkeep_…"
      autocomplete="off"
      spellcheck="false"
      :aria-invalid="Boolean(problem)"
      data-testid="vault-key-input"
    />
    <span v-if="problem" class="mt-1 block text-xs text-destructive">{{ problem }}</span>
    <span v-else class="mt-1 block text-xs text-muted-foreground">This computer doesn't have your vault key. Paste it from where you saved it.</span>
  </label>
</template>
