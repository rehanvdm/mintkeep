<script setup lang="ts">
// Off by default: a copy of the credentials file holds access keys in plain text, so the app reminds each day to delete
// it (BackupsNotice).
import { onMounted, ref } from "vue";
import { ChevronRight, TriangleAlert } from "lucide-vue-next";
import { backupDay, backupNames } from "../../../shared/backups";
import type { AppStore } from "../../composables/useAppState";
import Checkbox from "../ui/Checkbox.vue";
import InfoTip from "../ui/InfoTip.vue";

const checked = defineModel<boolean>({ default: false });
const props = defineProps<{ store: AppStore }>();
const info = `MintKeep copies your config and credentials files next to them, with today's date in the name, for example credentials.${backupDay(new Date())}.bak. More copies the same day get a number, like .1.bak. MintKeep never restores or changes the copies.`;

const existing = ref<string[]>([]);
// The dialog's content mounts each time it opens, so the list is fresh.
onMounted(async () => {
  const s = props.store.state.value;
  if (!s) return;
  existing.value = backupNames(await props.store.listAwsBackupFolders().catch(() => []), [s.configFile, s.credentialsFile]);
});
</script>

<template>
  <div class="space-y-1.5" data-testid="backup-option">
    <div class="flex items-center gap-2 text-[13px]">
      <label class="flex items-center gap-2">
        <Checkbox v-model="checked" data-testid="backup-checkbox" />
        Save a dated copy of my AWS files
      </label>
      <InfoTip :text="info" />
    </div>
    <details v-if="existing.length" class="group text-xs text-muted-foreground" data-testid="backup-existing">
      <summary class="flex cursor-default list-none items-center gap-1 select-none [&::-webkit-details-marker]:hidden">
        <ChevronRight class="size-3.5 transition-transform group-open:rotate-90" />
        Copies you have ({{ existing.length }})
      </summary>
      <ul class="selectable mt-1 ml-5 space-y-0.5 font-mono" data-testid="backup-existing-list">
        <li v-for="name in existing" :key="name">{{ name }}</li>
      </ul>
    </details>
    <p v-if="checked" class="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400" data-testid="backup-warning">
      <TriangleAlert class="mt-px size-3.5 shrink-0" />
      <span>Security risk: the copies can hold access keys in plain text. Delete them as soon as you can. MintKeep reminds you each day while they exist.</span>
    </p>
  </div>
</template>
