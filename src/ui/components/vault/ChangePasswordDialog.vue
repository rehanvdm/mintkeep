<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import { passwordProblem } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import PasswordInput from "../ui/PasswordInput.vue";
import Modal from "../ui/Modal.vue";
import PasswordStrength from "./PasswordStrength.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();

const form = reactive({ current: "", next: "" });
const showErrors = ref(false);
const { busy, error, run } = useBusy();
const first = ref<InstanceType<typeof PasswordInput>>();

const problems = computed(() => ({
  current: form.current ? undefined : "Enter your current password",
  next: passwordProblem(form.next) ?? (form.next === form.current ? "Use a different password" : undefined),
}));
const show = (k: keyof typeof problems.value) => (showErrors.value ? problems.value[k] : undefined);

watch(open, async (o) => {
  Object.assign(form, { current: "", next: "" });
  if (!o) return;
  showErrors.value = false;
  error.value = undefined;
  await nextTick();
  first.value?.focus();
});

function save() {
  showErrors.value = true;
  if (Object.values(problems.value).some(Boolean)) return;
  return run(async () => {
    const r = await props.store.changeVaultPassword(form.current, form.next);
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
  });
}
</script>

<template>
  <Modal v-model:open="open" title="Change vault password" description="Your access keys are re-encrypted with the new password. The vault key stays the same. We recommend 12 characters or more, with mixed character types." class="w-[min(440px,calc(100vw-32px))]" persistent data-testid="password-dialog">
    <form class="space-y-4" @submit.prevent="save">
      <label class="block">
        <span class="text-[13px] font-medium">Current password</span>
        <PasswordInput ref="first" v-model="form.current" class="mt-1.5" autocomplete="current-password" :aria-invalid="Boolean(show('current'))" data-testid="password-current" />
        <span v-if="show('current')" class="mt-1 block text-xs text-destructive">{{ show("current") }}</span>
      </label>
      <label class="block">
        <span class="text-[13px] font-medium">New password</span>
        <PasswordInput v-model="form.next" class="mt-1.5" autocomplete="new-password" :aria-invalid="Boolean(show('next'))" data-testid="password-next" />
        <span v-if="show('next')" class="mt-1 block text-xs text-destructive">{{ show("next") }}</span>
        <PasswordStrength :password="form.next" />
      </label>
      <ErrorNote v-if="error" data-testid="password-error">{{ error }}</ErrorNote>
      <button type="submit" class="hidden" />
    </form>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy" data-testid="password-save" @click="save">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Change password
        </Button>
      </div>
    </template>
  </Modal>
</template>
