<script setup lang="ts">
// The picture is shrunk in the webview before it's saved.
import { computed, nextTick, ref, watch } from "vue";
import { ImagePlus, LoaderCircle, Trash2, X } from "lucide-vue-next";
import type { AccountGroup } from "../../shared/types";
import { hashColour, type ColourId } from "../../shared/colours";
import type { AppStore } from "../composables/useAppState";
import { useBusy } from "../composables/useBusy";
import { plural } from "@/lib/utils";
import { PICTURE_TYPES, squarePicture } from "@/lib/picture";
import GroupAvatar from "./GroupAvatar.vue";
import Button from "./ui/Button.vue";
import ColourSwatches from "./ui/ColourSwatches.vue";
import ErrorNote from "./ui/ErrorNote.vue";
import Input from "./ui/Input.vue";
import Modal from "./ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; group?: AccountGroup; mode: "create" | "rename" | "delete"; count: number }>();
const emit = defineEmits<{ created: [group: AccountGroup] }>();

const name = ref("");
const colour = ref<ColourId | null>(null);
const image = ref<string | null>(null);
const pictureError = ref<string>();
const dragging = ref(false);
const { busy, error, run } = useBusy();
const input = ref<InstanceType<typeof Input>>();
const fileInput = ref<HTMLInputElement>();

watch(open, async (o) => {
  if (!o) return;
  const g = props.mode === "create" ? undefined : props.group;
  name.value = g?.name ?? "";
  colour.value = g?.colour ?? null;
  image.value = g?.image ?? null;
  error.value = pictureError.value = undefined;
  await nextTick();
  input.value?.focus();
  input.value?.el?.select();
});

/** A new group without a colour previews the one its name would get. */
const preview = computed(() => ({
  id: props.group?.id ?? (name.value.trim() || "new"),
  name: name.value.trim() || "?",
  ...(colour.value ? { colour: colour.value } : props.mode === "create" ? { colour: hashColour(name.value.trim() || "new") } : {}),
  ...(image.value ? { image: image.value } : {}),
}));

async function usePicture(file: Blob | undefined | null) {
  if (!file) return;
  pictureError.value = undefined;
  try {
    image.value = await squarePicture(file);
  } catch (err) {
    pictureError.value = (err as Error).message;
  }
}
function picked(e: Event) {
  const el = e.target as HTMLInputElement;
  void usePicture(el.files?.[0]);
  el.value = "";
}
function dropped(e: DragEvent) {
  dragging.value = false;
  void usePicture(e.dataTransfer?.files[0]);
}
function pasted(e: ClipboardEvent) {
  const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.kind === "file" && i.type.startsWith("image/"));
  if (!item) return;
  e.preventDefault();
  void usePicture(item.getAsFile());
}

function submit() {
  const g = props.group;
  if (props.mode === "create") {
    return run(async () => {
      // A new group without a chosen colour keeps the one its preview showed.
      const r = await props.store.saveGroup({ name: name.value, colour: colour.value ?? preview.value.colour ?? null, image: image.value });
      if (!r.ok) {
        error.value = r.message;
        return;
      }
      emit("created", r.group);
      open.value = false;
    });
  }
  if (!g) return;
  return run(async () => {
    if (props.mode === "rename") {
      const r = await props.store.saveGroup({ id: g.id, name: name.value, colour: colour.value, image: image.value });
      if (!r.ok) {
        error.value = r.message;
        return;
      }
    } else {
      const r = await props.store.deleteGroup(g.id);
      if (!r.ok) return;
    }
    open.value = false;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="mode === 'create' ? 'New group' : mode === 'rename' ? 'Edit group' : `Delete ${group?.name}?`"
    :description="mode === 'delete' ? `${plural(count, 'account moves', 'accounts move')} to Ungrouped. Names, notes and bookmarks stay.` : undefined"
    class="w-[min(440px,calc(100vw-32px))]"
    data-testid="group-dialog"
  >
    <form v-if="mode !== 'delete'" class="space-y-4" @submit.prevent="submit" @paste="pasted">
      <div class="flex items-center gap-3">
        <button
          type="button"
          :class="[
            'relative shrink-0 rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            dragging ? 'ring-2 ring-ring ring-offset-2 ring-offset-background' : '',
          ]"
          title="Choose a picture (or drop / paste one)"
          aria-label="Choose a picture for the group"
          data-testid="group-picture-preview"
          @click="fileInput?.click()"
          @dragover.prevent="dragging = true"
          @dragleave="dragging = false"
          @drop.prevent="dropped"
        >
          <GroupAvatar :group="preview" :size="48" />
        </button>
        <Input
          ref="input"
          v-model="name"
          maxlength="40"
          autocomplete="off"
          placeholder="Group name, e.g. Personal, Work or Client A"
          aria-label="Group name"
          data-testid="group-name-input"
        />
      </div>

      <div class="space-y-1.5">
        <div class="text-[13px] font-medium">Picture</div>
        <div class="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" class="h-7 text-xs" data-testid="group-picture-choose" @click="fileInput?.click()">
            <ImagePlus class="size-3.5" /> {{ image ? "Change…" : "Choose…" }}
          </Button>
          <Button
            v-if="image"
            type="button"
            variant="ghost"
            size="icon"
            class="size-7 text-muted-foreground"
            title="Remove the picture"
            aria-label="Remove the picture"
            data-testid="group-picture-remove"
            @click="image = null"
          >
            <X class="size-3.5" />
          </Button>
          <span v-if="!image" class="text-xs text-muted-foreground">or drop / paste one</span>
        </div>
        <input ref="fileInput" type="file" :accept="PICTURE_TYPES" class="hidden" data-testid="group-picture-input" @change="picked" />
        <p v-if="pictureError" class="text-xs text-destructive" data-testid="group-picture-error">{{ pictureError }}</p>
      </div>

      <div class="space-y-1.5">
        <div class="text-[13px] font-medium">Colour</div>
        <ColourSwatches v-model="colour" label="Group colour" :none-label="mode === 'create' ? 'Pick one for me' : 'Automatic'" />
      </div>

      <ErrorNote v-if="error" data-testid="group-error">{{ error }}</ErrorNote>
    </form>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :variant="mode === 'delete' ? 'destructive' : 'default'" :disabled="busy" data-testid="group-submit" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <Trash2 v-else-if="mode === 'delete'" class="size-4" />
          {{ mode === "create" ? "Add" : mode === "rename" ? "Save" : "Delete" }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
