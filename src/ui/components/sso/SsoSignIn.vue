<script setup lang="ts">
import { Globe, LoaderCircle } from "lucide-vue-next";
import type { SsoSessionSummary } from "../../../shared/types";
import { shortUrl } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";

defineProps<{ session: SsoSessionSummary; waiting: boolean; error?: string; reason?: string }>();
const emit = defineEmits<{ signIn: []; cancel: [] }>();
</script>

<template>
  <div class="flex flex-col items-center px-4 py-6 text-center" data-testid="sso-sign-in">
    <div class="mb-4 flex size-12 items-center justify-center rounded-xl border bg-card shadow-xs">
      <LoaderCircle v-if="waiting" class="size-6 animate-spin text-brand" />
      <Globe v-else class="size-6 text-brand" />
    </div>
    <template v-if="waiting">
      <h3 class="font-semibold">Finish signing in in your browser</h3>
      <p class="mt-1.5 max-w-sm text-[13px] leading-relaxed text-muted-foreground">
        Approve the request for <span class="font-medium text-foreground">{{ shortUrl(session.startUrl) }}</span>, then come
        back here. This window continues on its own.
      </p>
      <Button class="mt-5" variant="outline" data-testid="sign-in-cancel" @click="emit('cancel')">Cancel</Button>
    </template>
    <template v-else>
      <h3 class="font-semibold">Sign in to {{ session.name }}</h3>
      <p class="mt-1.5 max-w-sm text-[13px] leading-relaxed text-muted-foreground">
        {{ reason ?? "MintKeep needs an active SSO session to list your accounts." }} Your browser opens
        <span class="font-medium text-foreground">{{ shortUrl(session.startUrl) }}</span>.
        <template v-if="session.vault">MintKeep keeps the sign-in encrypted in the vault, and your terminal uses it through MintKeep.</template>
        <template v-else>The AWS CLI keeps the sign-in, so your terminal is signed in too.</template>
      </p>
      <ErrorNote v-if="error" class="mt-4 max-w-md text-left" data-testid="sign-in-error">{{ error }}</ErrorNote>
      <Button class="mt-5" data-testid="sign-in-start" @click="emit('signIn')">
        <Globe class="size-4" />
        {{ error ? "Try again" : "Sign in with browser" }}
      </Button>
    </template>
  </div>
</template>
