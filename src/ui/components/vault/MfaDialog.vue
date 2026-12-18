<script setup lang="ts">
// Submits on the 6th digit.
import { computed, nextTick, ref, watch } from "vue";
import { LoaderCircle, Smartphone } from "lucide-vue-next";
import type { Prompt } from "../../../shared/types";
import { isMfaCode } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { NO_PASSWORD_MANAGER } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";

const props = defineProps<{ store: AppStore; prompt?: Prompt }>();
const emit = defineEmits<{ cancel: [] }>();

const code = ref("");
const { busy, error, run } = useBusy();
const input = ref<HTMLInputElement>();
const open = computed(() => props.prompt?.kind === "mfa");

const device = computed(() => props.prompt?.mfaSerial?.replace(/^arn:[^:]+:iam::(\d{12}):mfa\//, "$1 · ") ?? "");
const why = computed(() =>
  props.prompt?.requestedBy === "cli" ? `The AWS CLI asked for the credentials of ${props.prompt.profile}.` : `For ${props.prompt?.profile}.`,
);

watch(
  () => props.prompt?.id,
  async (id) => {
    if (!id) return;
    code.value = "";
    error.value = undefined;
    await nextTick();
    input.value?.focus();
  },
  { immediate: true },
);

function onInput(e: Event) {
  code.value = (e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 6);
  (e.target as HTMLInputElement).value = code.value;
  if (isMfaCode(code.value)) void submit();
}

function submit() {
  const p = props.prompt;
  if (!p || !isMfaCode(code.value)) return;
  return run(async () => {
    const r = await props.store.answerMfa(p.id, code.value);
    if (!r.ok) {
      error.value = r.message;
      code.value = "";
      await nextTick();
      input.value?.focus();
    }
  });
}
</script>

<template>
  <Modal :open="open" title="Enter your MFA code" :description="why" class="w-[min(440px,calc(100vw-32px))]" persistent data-testid="mfa-dialog" @update:open="(o) => !o && emit('cancel')">
    <form class="flex flex-col items-center gap-3 py-2" @submit.prevent="submit">
      <div class="flex items-center gap-2 text-[13px] text-muted-foreground">
        <Smartphone class="size-4" />
        <span class="selectable font-mono text-xs" data-testid="mfa-device">{{ device }}</span>
      </div>
      <input
        ref="input"
        :value="code"
        inputmode="numeric"
        autocomplete="one-time-code"
        v-bind="NO_PASSWORD_MANAGER"
        maxlength="6"
        placeholder="000000"
        aria-label="MFA code"
        :aria-invalid="Boolean(error)"
        class="h-12 w-48 rounded-lg border border-input bg-card text-center font-mono text-2xl tracking-[0.35em] shadow-xs outline-none placeholder:text-muted-foreground/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-[invalid=true]:border-destructive"
        data-testid="mfa-code"
        @input="onInput"
      />
      <ErrorNote v-if="error" class="w-full" data-testid="mfa-error">{{ error }}</ErrorNote>
      <p class="text-center text-xs text-muted-foreground">One code signs you in for 12 hours, in this app and every terminal.</p>
    </form>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" data-testid="mfa-cancel" @click="emit('cancel')">Cancel</Button>
        <Button :disabled="!code || code.length < 6 || busy" data-testid="mfa-submit" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Continue
        </Button>
      </div>
    </template>
  </Modal>
</template>
