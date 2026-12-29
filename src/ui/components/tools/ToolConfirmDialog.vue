<script setup lang="ts">
// Remove a login, or all the CLI tools.
import { computed, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import { SERVICES, toolCommand, type ServiceId } from "../../../shared/tools";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";

const what = defineModel<"remove" | ServiceId | undefined>("what");
const props = defineProps<{ store: AppStore }>();
const { busy, error, run } = useBusy();

/** Kept while the dialog closes. */
const shown = ref<"remove" | ServiceId>("remove");
watch(what, (w) => {
  error.value = undefined;
  if (w) shown.value = w;
});
const text = computed(() => {
  if (shown.value === "remove")
    return { title: "Remove the CLI tools?", description: "The commands stop working, and MintKeep deletes the sandbox. You can set it up again at any time.", button: "Remove" };
  const s = SERVICES[shown.value];
  const commands = s.tools.map(toolCommand).join(" and ");
  return {
    title: `Remove the ${s.name} login?`,
    description: `${commands} ${s.tools.length > 1 ? "stop" : "stops"} working until you connect again. The token stays valid at ${s.name}. Revoke it there if you no longer need it.`,
    button: "Remove login",
  };
});

function confirm() {
  return run(async () => {
    if (shown.value === "remove") await props.store.removeTools();
    else {
      const r = await props.store.disconnectTool(shown.value);
      if (!r.ok) return void (error.value = r.message);
    }
    what.value = undefined;
  });
}
</script>

<template>
  <Modal :open="Boolean(what)" :title="text.title" class="w-[min(440px,calc(100vw-32px))]" data-testid="tool-confirm" @update:open="(o) => !o && (what = undefined)">
    <p class="text-[13px] text-muted-foreground">{{ text.description }}</p>
    <ErrorNote v-if="error" class="mt-3" data-testid="tool-confirm-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="what = undefined">Cancel</Button>
        <Button variant="destructive" :disabled="busy" data-testid="tool-confirm-button" @click="confirm">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          {{ text.button }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
