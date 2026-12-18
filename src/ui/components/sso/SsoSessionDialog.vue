<script setup lang="ts">
// The name can't change: it is what profiles point at.
import { reactive, ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import type { SsoSessionSummary } from "../../../shared/types";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";
import SsoSessionForm from "./SsoSessionForm.vue";
import { sessionDraftProblems, type SessionDraft } from "./sessionDraft";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; session?: SsoSessionSummary }>();

const draft = reactive<SessionDraft>({ startUrl: "", region: "", name: "" });
const showErrors = ref(false);
const { busy, error, run } = useBusy();

watch(open, (o) => {
  if (!o || !props.session) return;
  Object.assign(draft, { startUrl: props.session.startUrl ?? "", region: props.session.region ?? "", name: props.session.name });
  showErrors.value = false;
  error.value = undefined;
});

function save() {
  showErrors.value = true;
  error.value = undefined;
  if (Object.keys(sessionDraftProblems(draft, [])).length) return;
  return run(async () => {
    const r = await props.store.saveSsoSession({ ...draft, create: false });
    if (!r.ok) return void (error.value = r.message);
    open.value = false;
  });
}
</script>

<template>
  <Modal v-model:open="open" title="Edit SSO session" :description="session?.name" data-testid="session-dialog">
    <SsoSessionForm v-model="draft" editing :show-errors="showErrors" @keydown.enter="save" />
    <p class="mt-4 text-xs text-muted-foreground">
      After changing the portal URL, sign in again.
    </p>
    <ErrorNote v-if="error" class="mt-3" data-testid="session-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy" data-testid="session-save" @click="save">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Save
        </Button>
      </div>
    </template>
  </Modal>
</template>
