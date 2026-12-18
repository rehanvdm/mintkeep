<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { ArrowLeft, Eye, EyeOff, LoaderCircle, UserRound } from "lucide-vue-next";
import type { CallerIdentity } from "../../../shared/types";
import { isValidRegion, nameProblem, slug, suggestProfileName } from "../../../shared/sso";
import { endpointsFor, PARTITIONS } from "../../../shared/consoleUrl";
import { accessKeyIdProblem, mfaSerialProblem, partitionProblem, secretProblem } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { formatAccountId } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Input from "../ui/Input.vue";
import Modal from "../ui/Modal.vue";
import NativeSelect from "../ui/NativeSelect.vue";
import RegionInput from "../ui/RegionInput.vue";
import MfaDevicePicker from "./MfaDevicePicker.vue";
import VaultGateForm from "./VaultGateForm.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ back: [] }>();

type Step = "vault" | "keys" | "details";

const step = ref<Step>("keys");
const creatingVault = ref(false);
const { busy, error, run } = useBusy();
const showErrors = ref(false);
const keys = reactive({ accessKeyId: "", secretAccessKey: "", partition: "aws" });
const PARTITION_OPTIONS = Object.entries(PARTITIONS).map(([value, p]) => ({ value, label: value === "aws" ? "AWS (standard regions)" : p.name }));
const showSecret = ref(false);
const identity = ref<CallerIdentity>();
const devices = ref<string[]>([]);
const mfaSerial = ref<string>();
const details = reactive({ name: "", region: "" });
const firstInput = ref<InstanceType<typeof Input>>();
const gate = ref<InstanceType<typeof VaultGateForm>>();

const state = computed(() => props.store.state.value);
const profileNames = computed(() => new Set((state.value?.profiles ?? []).map((p) => p.name)));

const keyProblems = computed(() => ({ accessKeyId: accessKeyIdProblem(keys.accessKeyId.trim()), secretAccessKey: secretProblem(keys.secretAccessKey.trim()) }));
const detailProblems = computed(() => ({
  name: nameProblem(details.name) ?? (profileNames.value.has(details.name) ? "A profile with this name already exists" : undefined),
  region: isValidRegion(details.region)
    ? partitionProblem({ partition: keys.partition, region: details.region })
    : `Enter a region, like ${endpointsFor(keys.partition).defaultRegion}`,
  mfa: mfaSerialProblem(mfaSerial.value),
}));
const show = <T extends Record<string, string | undefined>>(p: T, k: keyof T) => (showErrors.value ? p[k] : undefined);

const title = computed(() =>
  step.value === "vault" ? (creatingVault.value ? "Create your vault" : "Unlock the vault") : step.value === "keys" ? "Add access keys" : "Name the profile",
);
const description = computed(() => {
  if (step.value === "vault") return creatingVault.value ? "MintKeep encrypts your access keys with a vault key and a vault password." : "Enter your vault password to add keys to the vault.";
  if (step.value === "keys") return "An IAM user's long-term access key. It's checked with AWS and then stored in the vault.";
  if (!identity.value) return "";
  const partition = keys.partition === "aws" ? "" : `${endpointsFor(keys.partition).name} `;
  return `${identity.value.userName ?? "IAM user"} in ${partition}account ${formatAccountId(identity.value.accountId)}`;
});

watch(open, (o) => {
  Object.assign(keys, { accessKeyId: "", secretAccessKey: "", partition: "aws" });
  if (!o) return;
  Object.assign(details, { name: "", region: "" });
  identity.value = undefined;
  devices.value = [];
  showSecret.value = false;
  const status = state.value?.vault.status ?? "none";
  creatingVault.value = status === "none";
  go(status === "unlocked" ? "keys" : "vault");
});

// The last check's error was about the other partition.
watch(
  () => keys.partition,
  () => (error.value = undefined),
);

async function go(s: Step) {
  step.value = s;
  showErrors.value = false;
  error.value = undefined;
  await nextTick();
  firstInput.value?.focus();
}

function submitKeys() {
  showErrors.value = true;
  keys.accessKeyId = keys.accessKeyId.trim();
  keys.secretAccessKey = keys.secretAccessKey.trim();
  if (keyProblems.value.accessKeyId || keyProblems.value.secretAccessKey) return;
  return run(async () => {
    const r = await props.store.checkAccessKeys({ ...keys });
    if (!r.ok) {
      // GovCloud and China keys are unknown to the standard partition.
      const hint = r.code === "invalid_keys" && keys.partition === "aws" ? " GovCloud or China keys? Choose that partition." : "";
      error.value = r.message + hint;
      return;
    }
    identity.value = r.identity;
    devices.value = r.mfaDevices;
    mfaSerial.value = r.mfaDevices[0];
    const def = state.value?.profiles.find((p) => p.name === "default")?.region;
    const inPartition = def && isValidRegion(def) && !partitionProblem({ partition: keys.partition, region: def });
    details.region = inPartition ? def : endpointsFor(keys.partition).defaultRegion;
    details.name = suggestProfileName(slug(r.identity.userName ?? "") || "iam-user", "", profileNames.value);
    await go("details");
  });
}

function save() {
  showErrors.value = true;
  if (Object.values(detailProblems.value).some(Boolean)) return;
  return run(async () => {
    const r = await props.store.saveAccessKeys({ ...keys, name: details.name, region: details.region, mfaSerial: mfaSerial.value });
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
  });
}

function back() {
  if (step.value === "details") return go("keys");
  open.value = false;
  emit("back");
}
</script>

<template>
  <Modal v-model:open="open" :title="title" :description="description" persistent data-testid="keys-dialog">
    <VaultGateForm v-if="step === 'vault'" ref="gate" :store="store" data-testid="keys-vault" @done="go('keys')" />

    <form v-else-if="step === 'keys'" class="space-y-4" data-testid="keys-form" @submit.prevent="submitKeys">
      <label class="block">
        <span class="text-[13px] font-medium">Access key ID</span>
        <Input
          ref="firstInput"
          v-model="keys.accessKeyId"
          class="mt-1.5 font-mono text-[12.5px]"
          placeholder="AKIA…"
          spellcheck="false"
          autocomplete="off"
          :aria-invalid="Boolean(show(keyProblems, 'accessKeyId'))"
          data-testid="keys-id"
        />
        <span v-if="show(keyProblems, 'accessKeyId')" class="mt-1 block text-xs text-destructive">{{ show(keyProblems, "accessKeyId") }}</span>
      </label>
      <label class="block">
        <span class="text-[13px] font-medium">Secret access key</span>
        <div class="relative mt-1.5">
          <Input
            v-model="keys.secretAccessKey"
            :type="showSecret ? 'text' : 'password'"
            class="pr-9 font-mono text-[12.5px]"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(show(keyProblems, 'secretAccessKey'))"
            data-testid="keys-secret"
          />
          <button
            type="button"
            class="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
            :aria-label="showSecret ? 'Hide secret' : 'Show secret'"
            @click="showSecret = !showSecret"
          >
            <EyeOff v-if="showSecret" class="size-3.5" />
            <Eye v-else class="size-3.5" />
          </button>
        </div>
        <span v-if="show(keyProblems, 'secretAccessKey')" class="mt-1 block text-xs text-destructive">{{ show(keyProblems, "secretAccessKey") }}</span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">Never written to disk in plain text. Edit profile shows it when the vault is unlocked.</span>
      </label>
      <label class="block">
        <span class="text-[13px] font-medium">Partition</span>
        <NativeSelect v-model="keys.partition" :options="PARTITION_OPTIONS" class="mt-1.5 w-60" data-testid="keys-partition" />
      </label>
      <button type="submit" class="hidden" />
    </form>

    <form v-else class="space-y-4" data-testid="keys-details" @submit.prevent="save">
      <div v-if="identity" class="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2.5" data-testid="keys-identity">
        <UserRound class="size-4 shrink-0 text-muted-foreground" />
        <span class="selectable min-w-0 truncate font-mono text-xs">{{ identity.arn }}</span>
      </div>
      <div class="grid grid-cols-[1fr_10rem] gap-3">
        <label class="block">
          <span class="text-[13px] font-medium">Profile name</span>
          <Input
            ref="firstInput"
            v-model="details.name"
            class="mt-1.5 font-mono text-[12.5px]"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(show(detailProblems, 'name'))"
            data-testid="keys-name"
          />
          <span v-if="show(detailProblems, 'name')" class="mt-1 block text-xs text-destructive">{{ show(detailProblems, "name") }}</span>
        </label>
        <label class="block">
          <span class="text-[13px] font-medium">Region</span>
          <RegionInput
            v-model="details.region"
            class="mt-1.5 font-mono text-[12.5px]"
            :aria-invalid="Boolean(show(detailProblems, 'region'))"
            data-testid="keys-region"
          />
          <span v-if="show(detailProblems, 'region')" class="mt-1 block text-xs text-destructive">{{ show(detailProblems, "region") }}</span>
        </label>
      </div>
      <MfaDevicePicker v-model="mfaSerial" :devices="devices" :error="show(detailProblems, 'mfa')" />
      <button type="submit" class="hidden" />
    </form>

    <ErrorNote v-if="error" class="mt-3" data-testid="keys-error">{{ error }}</ErrorNote>

    <template #footer>
      <Button variant="ghost" data-testid="keys-back" @click="back"><ArrowLeft class="size-4" /> Back</Button>
      <div class="ml-auto">
        <Button v-if="step === 'vault'" :disabled="gate?.busy" data-testid="keys-vault-continue" @click="gate?.submit()">
          <LoaderCircle v-if="gate?.busy" class="size-4 animate-spin" />
          {{ creatingVault ? "Create vault" : "Unlock" }}
        </Button>
        <Button v-else-if="step === 'keys'" :disabled="busy" data-testid="keys-check" @click="submitKeys">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          {{ busy ? "Checking with AWS…" : "Continue" }}
        </Button>
        <Button v-else :disabled="busy" data-testid="keys-save" @click="save">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Save to vault
        </Button>
      </div>
    </template>
  </Modal>
</template>
