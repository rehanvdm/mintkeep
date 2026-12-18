<script setup lang="ts">
import Button from "../ui/Button.vue";
import Modal from "../ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
defineProps<{ from: string }>();
const emit = defineEmits<{ hide: [] }>();

function hide() {
  open.value = false;
  emit("hide");
}
</script>

<template>
  <Modal v-model:open="open" :title="`Hide the ${from} notice?`" class="w-[min(440px,calc(100vw-32px))]" data-testid="import-hide-dialog">
    <p class="text-[13px] text-muted-foreground">
      MintKeep will not show it again. You can bulk import from {{ from }} later in
      <span class="font-medium whitespace-nowrap text-foreground">Settings → General</span>.
    </p>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" size="sm" @click="open = false">Cancel</Button>
        <Button size="sm" data-testid="import-hide-confirm" @click="hide">Don't show again</Button>
      </div>
    </template>
  </Modal>
</template>
