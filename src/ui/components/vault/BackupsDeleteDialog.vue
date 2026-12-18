<script setup lang="ts">
// Only these exact paths are sent. The backend checks each one again before it deletes anything.
import { computed, ref, watch } from "vue";
import { LoaderCircle, Trash2 } from "lucide-vue-next";
import { plural, shortHome } from "@/lib/utils";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; files: string[] }>();

const { busy, error, run } = useBusy();
const folders = ref<{ dir: string; names: string[] }[]>();
/** Fixed when the dialog opens: what the user sees is what goes. */
const paths = ref<string[]>([]);
const marked = computed(() => new Set(paths.value));
/** Windows paths use "\\". */
const goes = (dir: string, name: string) => marked.value.has(`${dir}${dir.includes("\\") ? "\\" : "/"}${name}`);

watch(open, async (o) => {
  if (!o) return;
  error.value = folders.value = undefined;
  paths.value = [...props.files];
  try {
    folders.value = await props.store.listAwsBackupFolders();
  } catch (err) {
    error.value = String(err);
  }
});

function remove() {
  return run(async () => {
    const r = await props.store.deleteAwsBackups(paths.value);
    if (!r.ok) return void (error.value = r.message);
    open.value = false;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="`Delete ${plural(paths.length, 'copy', 'copies')} of your AWS files?`"
    description="MintKeep deletes only the files marked Delete. Everything else in the folder stays."
    class="w-[min(520px,calc(100vw-32px))]"
    data-testid="backups-delete-dialog"
  >
    <div v-if="!folders && !error" class="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
      <LoaderCircle class="size-4 animate-spin" /> Reading the folder…
    </div>
    <div v-for="f in folders" :key="f.dir" class="rounded-lg border not-first:mt-2">
      <p class="selectable border-b px-3 py-1.5 font-mono text-[11px] text-muted-foreground">{{ shortHome(f.dir) }}</p>
      <ul class="max-h-64 overflow-y-auto py-1 font-mono text-[12px]">
        <li
          v-for="n in f.names"
          :key="n"
          class="flex items-center justify-between gap-3 px-3 py-0.5"
          :class="goes(f.dir, n) && 'bg-red-500/10'"
          data-testid="backups-folder-entry"
        >
          <span class="selectable truncate" :class="goes(f.dir, n) ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground'">{{ n }}</span>
          <span v-if="goes(f.dir, n)" class="shrink-0 font-sans text-[11px] font-medium text-red-700 dark:text-red-400">Delete</span>
          <span v-else class="shrink-0 font-sans text-[11px] text-muted-foreground">Stays</span>
        </li>
      </ul>
    </div>
    <ErrorNote v-if="error" class="mt-3" data-testid="backups-delete-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button variant="destructive" :disabled="busy || !folders || !paths.length" data-testid="backups-delete-confirm" @click="remove">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <Trash2 v-else class="size-4" />
          Delete {{ plural(paths.length, "file", "files") }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
