<script setup lang="ts">
// Takes the login of the CLI on this computer, or a pasted token. Then: what to do next.
import { computed, nextTick, ref, watch } from "vue";
import { ExternalLink, LoaderCircle } from "lucide-vue-next";
import { agentToolsText, SERVICES, tokenProblem, type ServiceId } from "../../../shared/tools";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import CopyLine from "../ui/CopyLine.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import LinkButton from "../ui/LinkButton.vue";
import Modal from "../ui/Modal.vue";
import PasswordInput from "../ui/PasswordInput.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; service: ServiceId }>();

const info = computed(() => SERVICES[props.service]);
const native = computed(() => Boolean(props.store.state.value?.tools.nativeLogins.includes(props.service)));
const token = ref("");
const pasting = ref(false);
const showErrors = ref(false);
const done = ref<{ who?: string }>();
const { busy, error, run } = useBusy();
const problem = computed(() => tokenProblem(token.value.trim()));
const input = ref<InstanceType<typeof PasswordInput>>();

const title = computed(() => (done.value ? `${info.value.name} is connected` : `Connect ${info.value.name}`));
const description = computed(() => {
  if (done.value) return done.value.who ? `Commands run as ${done.value.who}. The login is in your vault.` : "The login is in your vault.";
  return "MintKeep keeps the login in your vault. Commands use it, but nothing outside MintKeep can read it.";
});

watch(open, (o) => {
  token.value = "";
  if (!o) return;
  error.value = done.value = undefined;
  showErrors.value = false;
  void paste(!native.value);
});
async function paste(on: boolean) {
  pasting.value = on;
  if (!on) return;
  await nextTick();
  input.value?.focus();
}

function connect(how: "move" | "token") {
  showErrors.value = how === "token";
  if (how === "token" && problem.value) return;
  return run(async () => {
    const r = how === "move" ? await props.store.moveToolLogin(props.service) : await props.store.connectTool(props.service, token.value.trim());
    if (r.ok) {
      token.value = "";
      done.value = { who: r.who };
    } else if (r.code !== "cancelled") {
      error.value = r.message;
      // The CLI has no login that MintKeep can take.
      if (how === "move" && r.code === "not_found") await paste(true);
    }
  });
}
</script>

<template>
  <Modal v-model:open="open" :title="title" :description="description" class="w-[min(500px,calc(100vw-32px))]" persistent data-testid="tool-connect-dialog">
    <div v-if="done" class="space-y-4 text-[13px]" data-testid="tool-connect-done">
      <section class="space-y-1.5">
        <h3 class="font-medium">Try it in a terminal</h3>
        <CopyLine :store="store" :text="info.example" what="the command" />
      </section>
      <section v-if="native" class="space-y-1.5" data-testid="tool-connect-native">
        <h3 class="font-medium">Remove the old login from {{ info.native.command }}</h3>
        <p class="text-xs text-muted-foreground">
          While <span class="font-mono">{{ info.native.command }}</span> still has its own login, an agent can use that one without MintKeep.
        </p>
        <CopyLine :store="store" :text="info.native.logout" what="the command" />
      </section>
      <section class="space-y-1.5">
        <h3 class="font-medium">Tell your agents</h3>
        <p class="text-xs text-muted-foreground">Add this to your AGENTS.md or CLAUDE.md.</p>
        <CopyLine :store="store" :text="agentToolsText([service])" what="the text for your agents" prose />
      </section>
    </div>

    <form v-else class="space-y-4" @submit.prevent="connect('token')">
      <div v-if="native" class="flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5" data-testid="tool-connect-move">
        <div class="min-w-0 flex-1">
          <p class="text-[13px] font-medium">Use the login of {{ info.native.command }}</p>
          <p class="text-xs text-muted-foreground"><span class="font-mono">{{ info.native.command }}</span> on this Mac is logged in. MintKeep copies that login to your vault.</p>
        </div>
        <Button :variant="pasting ? 'outline' : 'default'" size="sm" :disabled="busy" data-testid="tool-connect-move-button" @click="connect('move')">
          <LoaderCircle v-if="busy && !pasting" class="size-3.5 animate-spin" /> Use it
        </Button>
      </div>
      <LinkButton v-if="!pasting" data-testid="tool-connect-paste" @click="paste(true)">Use another token</LinkButton>
      <label v-else class="block">
        <span class="flex items-center justify-between gap-2">
          <span class="text-[13px] font-medium">{{ info.tokenName }}</span>
          <LinkButton class="inline-flex items-center gap-1" data-testid="tool-token-link" @click="store.openLink(info.tokenLink)">Create one <ExternalLink class="size-3" /></LinkButton>
        </span>
        <PasswordInput
          ref="input"
          v-model="token"
          class="mt-1.5 font-mono text-[12.5px]"
          :placeholder="info.tokenHint"
          autocomplete="off"
          :aria-invalid="Boolean(showErrors && problem)"
          data-testid="tool-token"
        />
        <span v-if="showErrors && problem" class="mt-1 block text-xs text-destructive" data-testid="tool-token-problem">{{ problem }}</span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">{{ info.tokenHelp }}</span>
      </label>
      <ErrorNote v-if="error" data-testid="tool-connect-error">{{ error }}</ErrorNote>
      <button type="submit" class="hidden" />
    </form>

    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button v-if="done" data-testid="tool-connect-close" @click="open = false">Done</Button>
        <template v-else>
          <Button variant="outline" @click="open = false">Cancel</Button>
          <Button v-if="pasting" :disabled="busy" data-testid="tool-connect-submit" @click="connect('token')">
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            {{ busy ? `Checking with ${info.name}…` : "Connect" }}
          </Button>
        </template>
      </div>
    </template>
  </Modal>
</template>
