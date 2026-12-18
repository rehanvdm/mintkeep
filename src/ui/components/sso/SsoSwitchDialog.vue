<script setup lang="ts">
// Shows the AWS config lines that change. After Switch writes them, the caller signs in.
import { computed, ref, watch } from "vue";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { backupFirst } from "../../composables/useVaultMove";
import { normalizeStartUrl, ssoSessionValues } from "../../../shared/sso";
import { DIFF, diffMark } from "@/lib/tones";
import { shortHome } from "@/lib/utils";
import BackupOption from "../vault/BackupOption.vue";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Modal from "../ui/Modal.vue";

const props = defineProps<{ store: AppStore }>();
const ask = computed(() => props.store.ssoSwitch.value);

const open = computed({
  get: () => Boolean(ask.value),
  set: (o) => {
    if (!o) ask.value?.answer("cancel");
  },
});

const title = computed(() => {
  const names = ask.value?.group.profiles ?? [];
  return `Switch ${names.length === 1 ? names[0] : `${names.length} profiles`} to the new SSO format`;
});

type Line = { text: string; change?: "removed" | "added" };

/** `sso_session` last, where the edit puts it. */
const sections = computed<Line[][]>(() => {
  const a = ask.value;
  const up = a?.group.upgrade;
  if (!a || !up) return [];
  const { startUrl, region, profiles } = a.group;
  const added = (text: string): Line => ({ text, change: "added" });
  const session = up.create
    ? [
        [
          added(`[sso-session ${up.session}]`),
          ...Object.entries(ssoSessionValues(normalizeStartUrl(startUrl)!, region!)).map(([k, v]) => added(`${k} = ${v}`)),
        ],
      ]
    : [];
  return [
    ...session,
    ...profiles.map((name): Line[] => [
      { text: `[profile ${name}]` },
      { text: `sso_start_url = ${startUrl}`, change: "removed" },
      { text: `sso_region = ${region}`, change: "removed" },
      added(`sso_session = ${up.session}`),
    ]),
  ];
});

const lineClass = (l: Line) => DIFF[l.change ?? "same"];

/** Before "Move to vault" (`move`), the switch is its first change: the dated copy comes first, like in the other moves. */
const backup = ref(false);
const { busy, error, run } = useBusy();
watch(ask, () => {
  backup.value = false;
  error.value = undefined;
});
function submit() {
  const a = ask.value;
  return run(async () => {
    if ((error.value = await backupFirst(props.store, Boolean(a?.move && backup.value)))) return;
    a?.answer("switch");
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="title"
    description="The old format needs a browser sign-in every 8 hours. The new one renews on its own for as long as your organisation allows."
    class="w-[min(560px,calc(100vw-32px))]"
    data-testid="sso-switch-dialog"
  >
    <p class="mb-1.5 truncate font-mono text-xs text-muted-foreground" :title="store.state.value?.configFile">
      {{ shortHome(store.state.value?.configFile ?? "") }}
    </p>
    <div class="selectable space-y-3 overflow-x-auto rounded-lg border bg-muted/40 py-2.5 font-mono text-[12px] leading-relaxed">
      <div v-for="(lines, i) in sections" :key="i" data-testid="switch-section">
        <div v-for="l in lines" :key="l.text" :class="['px-3 whitespace-pre', lineClass(l)]" :data-change="l.change" data-testid="switch-line">
          {{ diffMark(l.change) }} {{ l.text }}
        </div>
      </div>
    </div>
    <BackupOption v-if="ask?.move" v-model="backup" class="mt-3" :store="store" />
    <ErrorNote v-if="error" class="mt-3" data-testid="switch-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button v-if="ask?.signIn" variant="outline" data-testid="switch-sign-in-only" @click="ask.answer('sign-in')">Just sign in</Button>
        <Button v-else variant="outline" data-testid="switch-cancel" @click="ask?.answer('cancel')">Cancel</Button>
        <Button :disabled="busy" data-testid="switch-submit" @click="submit">{{ ask?.move ? "Switch and continue" : "Switch and sign in" }}</Button>
      </div>
    </template>
  </Modal>
</template>
