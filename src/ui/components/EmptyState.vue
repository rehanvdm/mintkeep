<script setup lang="ts">
import { CloudOff, Plus } from "lucide-vue-next";
import Button from "./ui/Button.vue";

defineProps<{ configFile: string }>();
const emit = defineEmits<{ add: [] }>();
</script>

<template>
  <div class="mx-auto mt-20 max-w-md text-center" data-testid="empty-state">
    <div class="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl border bg-card shadow-xs">
      <CloudOff class="size-6 text-muted-foreground" />
    </div>
    <h2 class="text-base font-semibold">No AWS profiles yet</h2>
    <p class="mt-2 text-[13px] leading-relaxed text-muted-foreground">
      Sign in with IAM Identity Center (SSO) and pick the accounts and roles you need, or add an IAM user's access keys
      to the encrypted vault. Profiles you add with the AWS
      CLI, for example <code class="rounded bg-muted px-1 py-0.5 font-mono text-xs whitespace-nowrap text-foreground">aws configure sso</code>,
      appear here automatically.
    </p>
    <Button class="mt-5" data-testid="empty-add" @click="emit('add')"><Plus class="size-4" /> Add profiles</Button>
    <p class="selectable mt-4 truncate font-mono text-xs text-muted-foreground" :title="configFile">{{ configFile }}</p>
  </div>
</template>
