<script setup lang="ts">
import { computed } from "vue";
import type { AppStore } from "../../../composables/useAppState";
import SsoSessions from "../../sso/SsoSessions.vue";
import SettingsSection from "../SettingsSection.vue";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ editSession: [session: string]; moveSso: [session: string]; moveLegacySso: [profile: string] }>();
const sessions = computed(() => props.store.state.value!.ssoSessions);
const legacy = computed(() => props.store.state.value!.legacySso);
</script>

<template>
  <SettingsSection title="SSO sessions">
    <SsoSessions
      v-if="sessions.length || legacy.length"
      :sessions="sessions"
      :legacy="legacy"
      :signing-in="store.signingIn"
      @sign-in="(s) => store.ssoLogin({ session: s })"
      @cancel="(s) => store.cancelSsoLogin({ session: s })"
      @edit="(s) => emit('editSession', s)"
      @move-to-vault="(s) => emit('moveSso', s)"
      @write-cache="(s, on) => store.setSsoWriteCache(s, on)"
      @legacy-sign-in="(g) => store.legacySsoAction(g, true)"
      @legacy-move="(g) => emit('moveLegacySso', g.profiles[0]!)"
      @legacy-cancel="(profile) => store.cancelSsoLogin({ profile })"
    />
    <p v-else class="px-4 py-6 text-center text-[13px] text-muted-foreground" data-testid="sso-sessions-empty">
      None yet. Add one with Add → Profiles… → IAM Identity Center (SSO).
    </p>
  </SettingsSection>
</template>
