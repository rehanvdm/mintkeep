<script setup lang="ts">
// Answer a "tool" prompt: a gh-mk, git-mk, ... command waits, before it starts or at a request that it makes. "This
// command" is the main answer: Enter gives it. Deny (or closing: X, Escape) refuses, a click outside does nothing.
import { computed, nextTick, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import { SERVICES, type ToolGrant } from "../../../shared/tools";
import type { Prompt } from "../../../shared/types";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { useEnterAnswer } from "../../composables/useEnterAnswer";
import { shortHome } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";

const props = defineProps<{ store: AppStore; prompt?: Prompt }>();
const emit = defineEmits<{ cancel: [] }>();

const { busy, error, run } = useBusy();
const open = computed(() => props.prompt?.kind === "tool");
const ask = computed(() => props.prompt?.tool);
const service = computed(() => (ask.value ? SERVICES[ask.value.service].name : ""));
const caller = computed(() => props.prompt?.caller);
const title = computed(() => {
  const what =
    ask.value?.kind === "change" ? `make this change in ${service.value}` : ask.value?.kind === "secret" ? `read these secrets from ${service.value}` : `run this with your ${service.value} login`;
  return caller.value ? `Allow ${caller.value} to ${what}?` : `${what[0]!.toUpperCase()}${what.slice(1)}?`;
});
/** git says itself what it does, and MintKeep can't check that before the start. */
const gitNote = computed(() => ask.value?.tool === "git" && ask.value.kind === "run");
const LABEL = "text-[13px] font-medium";

let primary: HTMLButtonElement | undefined;
const keepPrimary = (b: unknown) => (primary = (b as InstanceType<typeof Button> | null)?.$el);

function allow(grant: ToolGrant) {
  const p = props.prompt;
  if (!p) return;
  return run(async () => {
    const r = await props.store.answerToolPrompt(p.id, grant);
    if (!r.ok) error.value = r.message;
  });
}
useEnterAnswer(
  () => open.value,
  () => void allow("once"),
);
function focusDefault(e?: Event) {
  e?.preventDefault();
  primary?.focus();
}
watch(
  () => (open.value ? props.prompt?.id : undefined),
  async (id) => {
    error.value = undefined;
    if (!id) return;
    await nextTick();
    focusDefault();
  },
  { immediate: true },
);
</script>

<template>
  <Modal
    :open="open"
    :title="title"
    class="w-[min(500px,calc(100vw-32px))]"
    data-testid="tool-dialog"
    @update:open="(o) => !o && emit('cancel')"
    @open-auto-focus="focusDefault"
    @interact-outside="(e: Event) => e.preventDefault()"
  >
    <div v-if="ask" class="space-y-4">
      <section v-if="ask.what" class="space-y-1.5">
        <h3 :class="LABEL">Request</h3>
        <p class="selectable max-h-32 overflow-y-auto rounded-lg border border-amber-600/25 bg-amber-500/10 px-3 py-2 font-mono text-[12.5px] break-all" data-testid="tool-what">{{ ask.what }}</p>
      </section>
      <section class="space-y-1.5">
        <h3 :class="LABEL">Command</h3>
        <div class="rounded-lg border bg-card px-3 py-2">
          <p class="selectable max-h-40 overflow-y-auto font-mono text-[12.5px] break-words whitespace-pre-wrap" data-testid="tool-command">{{ ask.command }}</p>
          <p class="mt-1 truncate text-xs text-muted-foreground" :title="ask.folder" data-testid="tool-folder">in {{ shortHome(ask.folder) }}</p>
        </div>
      </section>
      <p v-if="gitNote" class="text-xs text-muted-foreground" data-testid="tool-git-note">With a yes, this command can read from and push to every repository of your login.</p>
      <p class="text-xs text-muted-foreground">1 hour covers every {{ service }} command {{ caller ? `of ${caller}` : "that you run" }}.</p>
      <ErrorNote v-if="error" data-testid="tool-dialog-error">{{ error }}</ErrorNote>
    </div>
    <template #footer>
      <!-- The dialog takes focus while the user types elsewhere: a Space must not answer it. Both events, as a button clicks on keyup. -->
      <div class="contents" @keydown.space.prevent @keyup.space.prevent>
        <Button variant="outline" data-testid="tool-deny" @click="emit('cancel')">Deny</Button>
        <div class="ml-auto flex gap-2">
          <Button variant="outline" :disabled="busy" data-testid="tool-allow-hour" @click="allow('hour')">Allow 1 hour</Button>
          <Button :ref="keepPrimary" class="ring-2 ring-ring ring-offset-2 ring-offset-background" :disabled="busy" data-testid="tool-allow-once" @click="allow('once')">
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            Allow this command
          </Button>
        </div>
      </div>
    </template>
  </Modal>
</template>
