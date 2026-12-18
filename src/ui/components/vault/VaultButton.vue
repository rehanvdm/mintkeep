<script setup lang="ts">
// With "Lock after each use" there is nothing to unlock by hand, so a click opens Settings → Vault. The caller hides it
// while there is no vault.
import { computed } from "vue";
import { LockClosed, LockOpen } from "../icons/locks";
import type { VaultState } from "../../../shared/types";
import { formatRemaining } from "@/lib/utils";
import Button from "../ui/Button.vue";

/** `settingsKnown`: the vault was opened this run. Before that `autoLockMinutes` is only the default. `now`: the shared clock (useNow). */
const props = defineProps<{ vault: VaultState; settingsKnown: boolean; now: number }>();
const emit = defineEmits<{ unlock: []; lock: []; settings: [] }>();

const unlocked = computed(() => props.vault.status === "unlocked");
const eachUse = computed(() => props.settingsKnown && props.vault.autoLockMinutes === 0);
const title = computed(() => {
  if (unlocked.value) {
    const { locksAt } = props.vault;
    return `Vault unlocked${locksAt ? `, locks in ${formatRemaining(Date.parse(locksAt) - props.now)}` : ""}. Click to lock.`;
  }
  return eachUse.value ? "Vault locked. It asks for the password each time. Click for settings." : "Vault locked. Click to unlock.";
});

function click() {
  if (unlocked.value) emit("lock");
  else if (eachUse.value) emit("settings");
  else emit("unlock");
}
</script>

<template>
  <Button variant="ghost" size="icon" :aria-label="title" :title="title" data-tip-fast data-testid="vault-button" @click="click">
    <LockOpen v-if="unlocked" class="size-4 text-muted-foreground" />
    <LockClosed v-else class="size-4 text-muted-foreground" />
  </Button>
</template>
