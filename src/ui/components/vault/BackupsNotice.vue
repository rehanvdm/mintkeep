<script setup lang="ts">
// A copy of the credentials file holds access keys in plain text.
import { computed } from "vue";
import { TriangleAlert } from "lucide-vue-next";
import { plural, shortHome } from "@/lib/utils";
import Button from "../ui/Button.vue";
import InfoTip from "../ui/InfoTip.vue";

const props = defineProps<{ files: string[] }>();
const emit = defineEmits<{ delete: []; snooze: [] }>();

const info =
  "MintKeep made these files when you checked \"Save a dated copy of my AWS files\" while moving a profile to the vault, or used \"Export plain AWS files\" in Settings. MintKeep doesn't use them. When you no longer need them, it is safe to delete them.";

/** Windows paths use "\\". */
const split = (f: string) => {
  const i = Math.max(f.lastIndexOf("/"), f.lastIndexOf("\\"));
  return { dir: f.slice(0, i), name: f.slice(i + 1) };
};
/** The folder shows once when the files share one (the usual case). */
const where = computed(() => {
  const parts = props.files.map(split);
  const dirs = new Set(parts.map((p) => p.dir));
  const [dir] = dirs;
  return dirs.size === 1 && dir !== undefined
    ? `${parts.map((p) => p.name).join(", ")} in ${shortHome(dir)}`
    : props.files.map(shortHome).join(", ");
});
</script>

<template>
  <div class="flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[13px]" data-testid="backups-notice">
    <TriangleAlert class="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    <div class="min-w-0 flex-1">
      <p class="flex items-center gap-1.5 font-medium">
        Security risk: {{ plural(files.length, "copy", "copies") }} of your AWS files can hold access keys in plain text
        <InfoTip :text="info" />
      </p>
      <p class="selectable truncate text-[12px] text-muted-foreground" :title="files.join('\n')" data-testid="backups-files">{{ where }}</p>
    </div>
    <Button size="sm" variant="ghost" data-testid="backups-snooze" @click="emit('snooze')">Snooze for 1 day</Button>
    <Button size="sm" variant="outline" data-testid="backups-delete" @click="emit('delete')">Delete copies</Button>
  </div>
</template>
