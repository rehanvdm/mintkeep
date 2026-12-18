<script setup lang="ts">
// The name follows the start URL until the user edits it.
import { computed, ref, watch } from "vue";
import { suggestSessionName } from "../../../shared/sso";
import Input from "../ui/Input.vue";
import RegionInput from "../ui/RegionInput.vue";
import { sessionDraftProblems, type SessionDraft } from "./sessionDraft";

const draft = defineModel<SessionDraft>({ required: true });
const props = defineProps<{ editing?: boolean; showErrors?: boolean; takenNames?: string[] }>();

const nameTouched = ref(props.editing ?? false);
watch(
  () => draft.value.startUrl,
  (url) => {
    if (!nameTouched.value) draft.value.name = suggestSessionName(url);
  },
);

const problems = computed(() => sessionDraftProblems(draft.value, props.editing ? [] : (props.takenNames ?? [])));
const show = (k: keyof SessionDraft) => (props.showErrors ? problems.value[k] : undefined);
</script>


<template>
  <div class="space-y-4" data-testid="session-form">
    <label class="block">
      <span class="text-[13px] font-medium">AWS access portal URL</span>
      <Input
        v-model="draft.startUrl"
        class="mt-1.5 font-mono text-[12.5px]"
        placeholder="https://my-org.awsapps.com/start"
        spellcheck="false"
        autocomplete="off"
        data-testid="session-start-url"
        :aria-invalid="Boolean(show('startUrl'))"
      />
      <span v-if="show('startUrl')" class="mt-1 block text-xs text-destructive">{{ show("startUrl") }}</span>
      <span v-else class="mt-1 block text-xs text-muted-foreground">The address you open to sign in to AWS, from your admin or the welcome email.</span>
    </label>
    <div class="grid grid-cols-2 gap-3">
      <label class="block">
        <span class="text-[13px] font-medium">SSO region</span>
        <RegionInput
          v-model="draft.region"
          class="mt-1.5 font-mono text-[12.5px]"
          placeholder="eu-west-1"
          data-testid="session-region"
          :aria-invalid="Boolean(show('region'))"
        />
        <span v-if="show('region')" class="mt-1 block text-xs text-destructive">{{ show("region") }}</span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">Where IAM Identity Center is set up.</span>
      </label>
      <label class="block">
        <span class="text-[13px] font-medium">Session name</span>
        <Input
          v-model="draft.name"
          class="mt-1.5 font-mono text-[12.5px]"
          :disabled="editing"
          spellcheck="false"
          autocomplete="off"
          data-testid="session-name"
          :aria-invalid="Boolean(show('name'))"
          @input="nameTouched = true"
        />
        <span v-if="show('name')" class="mt-1 block text-xs text-destructive">{{ show("name") }}</span>
        <span v-else class="mt-1 block text-xs text-muted-foreground">
          {{ editing ? "Profiles refer to the session by this name." : "How the AWS config and CLI refer to it." }}
        </span>
      </label>
    </div>
  </div>
</template>
