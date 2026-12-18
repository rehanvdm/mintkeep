<script setup lang="ts">
// The model is the device ARN (undefined = no MFA). The parent validates it with isValidMfaSerial.
import { ref, watch } from "vue";
import { ShieldCheck, ShieldOff, Smartphone } from "lucide-vue-next";
import { cn } from "@/lib/utils";
import Input from "../ui/Input.vue";
import RadioDot from "../ui/RadioDot.vue";

const serial = defineModel<string | undefined>({ required: true });
const props = defineProps<{ devices: string[]; error?: string }>();

const OTHER = "\u0000other";
const NONE = "\u0000none";
const choice = ref(props.devices[0] ?? NONE);
const other = ref("");

watch(
  [choice, other],
  () => {
    serial.value = choice.value === NONE ? undefined : choice.value === OTHER ? other.value.trim() : choice.value;
  },
  { immediate: true },
);

const optionClass = (active: boolean) =>
  cn(
    "flex w-full items-center gap-3 rounded-lg border bg-card px-3 py-2.5 text-left shadow-xs transition-colors",
    active ? "border-brand ring-[3px] ring-brand/15" : "hover:bg-accent/60",
  );
</script>

<template>
  <fieldset class="space-y-2" data-testid="keys-mfa">
    <legend class="mb-1.5 text-[13px] font-medium">MFA</legend>
    <button
      v-for="d in devices"
      :key="d"
      type="button"
      role="radio"
      :aria-checked="choice === d"
      :class="optionClass(choice === d)"
      data-testid="mfa-option"
      @click="choice = d"
    >
      <RadioDot :checked="choice === d" />
      <ShieldCheck class="size-4 text-emerald-600 dark:text-emerald-400" />
      <span class="min-w-0 flex-1">
        <span class="block text-[13px] font-medium">Ask for a code once every 12 hours</span>
        <span class="block truncate font-mono text-xs text-muted-foreground">{{ d }}</span>
      </span>
    </button>
    <div :class="cn(optionClass(choice === OTHER), 'block p-0')">
      <button type="button" role="radio" :aria-checked="choice === OTHER" class="flex w-full items-center gap-3 px-3 py-2.5 text-left" data-testid="mfa-option-other" @click="choice = OTHER">
        <RadioDot :checked="choice === OTHER" />
        <Smartphone class="size-4 text-muted-foreground" />
        <span class="text-[13px] font-medium">{{ devices.length ? "A different MFA device" : "My MFA device" }}</span>
        <span v-if="!devices.length" class="text-xs text-muted-foreground">(not allowed to list it, or none found)</span>
      </button>
      <div v-if="choice === OTHER" class="border-t px-3 pt-3 pb-3">
        <Input
          v-model="other"
          class="font-mono text-[12.5px]"
          placeholder="arn:aws:iam::123456789012:mfa/name"
          spellcheck="false"
          :aria-invalid="Boolean(error)"
          data-testid="mfa-other-serial"
        />
        <span v-if="error" class="mt-1 block text-xs text-destructive">{{ error }}</span>
      </div>
    </div>
    <button type="button" role="radio" :aria-checked="choice === NONE" :class="optionClass(choice === NONE)" data-testid="mfa-option-none" @click="choice = NONE">
      <RadioDot :checked="choice === NONE" />
      <ShieldOff class="size-4 text-muted-foreground" />
      <span class="min-w-0 flex-1">
        <span class="block text-[13px] font-medium">No MFA</span>
        <span class="block text-xs text-muted-foreground" data-testid="mfa-none-note">
          12-hour sessions without a code. AWS blocks IAM calls in these sessions. Add MFA or a role to make IAM calls.
        </span>
      </span>
    </button>
  </fieldset>
</template>
