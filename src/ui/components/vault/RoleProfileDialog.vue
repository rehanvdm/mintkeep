<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { ArrowLeft, LoaderCircle, Repeat } from "lucide-vue-next";
import { KIND_LABEL } from "../../../shared/profileListing";
import { isValidRegion, nameProblem, suggestProfileName } from "../../../shared/sso";
import { canBeSourceProfile, parseRoleInput, vaultSource } from "../../../shared/vault";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { formatAccountId } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Input from "../ui/Input.vue";
import Modal from "../ui/Modal.vue";
import NativeSelect from "../ui/NativeSelect.vue";
import RegionInput from "../ui/RegionInput.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ back: [] }>();

const form = reactive({ role: "", source: "", name: "", region: "" });
const touched = reactive({ name: false, region: false });
const showErrors = ref(false);
const { busy, error, run } = useBusy();
const roleInput = ref<InstanceType<typeof Input>>();

const profiles = computed(() => props.store.state.value?.profiles ?? []);
// Vault profiles first: that's what this flow is mostly for (roles on top of IAM users).
const sources = computed(() =>
  profiles.value.filter(canBeSourceProfile).sort((a, b) => Number(b.vault) - Number(a.vault) || a.name.localeCompare(b.name)),
);
const sourceOptions = computed(() => sources.value.map((p) => ({ value: p.name, label: `${p.name} · ${p.vault ? "Vault" : KIND_LABEL[p.kind]}` })));
const source = computed(() => profiles.value.find((p) => p.name === form.source));
const role = computed(() => parseRoleInput(form.role));
const parsedRole = computed(() => ("problem" in role.value ? undefined : role.value));
const taken = computed(() => new Set(profiles.value.map((p) => p.name)));

const problems = computed(() => ({
  role: "problem" in role.value ? role.value.problem : undefined,
  source: source.value ? undefined : "Pick the profile that assumes the role",
  name: nameProblem(form.name) ?? (taken.value.has(form.name) ? "A profile with this name already exists" : undefined),
  region: isValidRegion(form.region) ? undefined : "Enter a region, like eu-west-1",
}));
const show = (k: keyof typeof problems.value) => (showErrors.value || (k === "role" && form.role) ? problems.value[k] : undefined);
const viaVault = computed(() => (source.value ? vaultSource(profiles.value, source.value.name) : undefined));

watch(open, async (o) => {
  if (!o) return;
  Object.assign(form, { role: "", source: sources.value[0]?.name ?? "", name: "", region: "" });
  Object.assign(touched, { name: false, region: false });
  showErrors.value = false;
  error.value = undefined;
  await nextTick();
  roleInput.value?.focus();
});

// Name and region follow the role and source until the user edits them.
watch([parsedRole, source], ([r, s]) => {
  if (!touched.name) form.name = r ? suggestProfileName(r.displayName ?? r.accountId, r.roleName, taken.value) : "";
  if (!touched.region) form.region = s?.region ?? "";
});

function create() {
  showErrors.value = true;
  const role = parsedRole.value;
  if (Object.values(problems.value).some(Boolean) || !role) return;
  return run(async () => {
    const r = await props.store.createRoleProfile({ name: form.name, roleArn: role.roleArn, sourceProfile: form.source, region: form.region });
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
  });
}
</script>

<template>
  <Modal v-model:open="open" title="Add a role" description="Assume an IAM role using one of your profiles." data-testid="role-dialog">
    <form class="space-y-4" @submit.prevent="create">
      <label class="block">
        <span class="text-[13px] font-medium">Role ARN or switch-role link</span>
        <Input
          ref="roleInput"
          v-model="form.role"
          class="mt-1.5 font-mono text-[12.5px]"
          placeholder="arn:aws:iam::123456789012:role/Admin"
          spellcheck="false"
          autocomplete="off"
          :aria-invalid="Boolean(show('role'))"
          data-testid="role-input"
        />
        <span v-if="show('role')" class="mt-1 block text-xs text-destructive">{{ show("role") }}</span>
        <span v-else-if="parsedRole" class="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="role-parsed">
          <Repeat class="size-3" /> {{ parsedRole.roleName }} in account {{ formatAccountId(parsedRole.accountId) }}
        </span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">From your admin, or the "Switch role" link in the AWS console.</span>
      </label>

      <label class="block">
        <span class="text-[13px] font-medium">Assume it with</span>
        <NativeSelect v-model="form.source" :options="sourceOptions" class="mt-1.5" data-testid="role-source" />
        <span v-if="show('source')" class="mt-1 block text-xs text-destructive">{{ show("source") }}</span>
        <span v-else-if="viaVault && source?.mfa" class="mt-1 block text-xs text-muted-foreground">
          Uses the MFA session of {{ viaVault }}: one code covers this role too.
        </span>
      </label>

      <div class="grid grid-cols-[1fr_10rem] gap-3">
        <label class="block">
          <span class="text-[13px] font-medium">Profile name</span>
          <Input
            v-model="form.name"
            class="mt-1.5 font-mono text-[12.5px]"
            spellcheck="false"
            autocomplete="off"
            :aria-invalid="Boolean(show('name'))"
            data-testid="role-name"
            @input="touched.name = true"
          />
          <span v-if="show('name')" class="mt-1 block text-xs text-destructive">{{ show("name") }}</span>
        </label>
        <label class="block">
          <span class="text-[13px] font-medium">Region</span>
          <RegionInput
            v-model="form.region"
            class="mt-1.5 font-mono text-[12.5px]"
            :aria-invalid="Boolean(show('region'))"
            data-testid="role-region"
            @input="touched.region = true"
          />
          <span v-if="show('region')" class="mt-1 block text-xs text-destructive">{{ show("region") }}</span>
        </label>
      </div>
      <button type="submit" class="hidden" />
    </form>
    <ErrorNote v-if="error" class="mt-3" data-testid="role-error">{{ error }}</ErrorNote>
    <template #footer>
      <Button variant="ghost" data-testid="role-back" @click="(open = false), emit('back')"><ArrowLeft class="size-4" /> Back</Button>
      <Button class="ml-auto" :disabled="busy" data-testid="role-create" @click="create">
        <LoaderCircle v-if="busy" class="size-4 animate-spin" />
        Add role
      </Button>
    </template>
  </Modal>
</template>
