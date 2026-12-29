<script setup lang="ts">
import { computed, ref } from "vue";
import { LockClosed, LockOpen } from "../../icons/locks";
import { lockOptions } from "../../../../shared/vault";
import type { AppStore } from "../../../composables/useAppState";
import { formatRemaining, plural } from "@/lib/utils";
import { useNow } from "../../../composables/useNow";
import Button from "../../ui/Button.vue";
import ErrorNote from "../../ui/ErrorNote.vue";
import NativeSelect from "../../ui/NativeSelect.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";
import ResetVaultDialog from "../../vault/ResetVaultDialog.vue";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ unlock: []; changePassword: []; showKey: []; changeKey: [] }>();
const state = computed(() => props.store.state.value!);
const vault = computed(() => state.value.vault);
const vaultProfiles = computed(() => plural(state.value.profiles.filter((p) => p.vault).length, "profile", "profiles"));
const now = useNow();
const unlocked = computed(() => vault.value.status === "unlocked");
/** No unlocked state to show: the password is asked whenever keys are needed. */
const eachUse = computed(() => vault.value.autoLockMinutes === 0);
const { error, attempt, reverted } = useAttempt();

const lockVault = () => void props.store.lockVault();
const resetOpen = ref(false);
const lockAfter = computed({
  // null = never: `??` would turn it into "after each use".
  get: () => vault.value.autoLockMinutes,
  set: (m: number | null) => void attempt(props.store.setAutoLock(m)),
});
const lockHelp = computed(() =>
  lockAfter.value === 0
    ? { text: "Locks right after the access keys are used.", info: "Temporary sessions made from the keys stay until they expire." }
    : lockAfter.value === null
      ? { text: "Stays unlocked until you lock it or quit MintKeep.", info: undefined }
      : { text: "Locks at this time after you unlock it, also while in use.", info: "Locking also forgets the temporary sessions made from the keys." },
);
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Lock">
      <SettingsRow title="Status" data-testid="settings-vault">
        <template #badge>
          <span class="flex items-center gap-1 text-[13px] font-normal" data-testid="vault-status">
            <LockOpen v-if="unlocked" class="size-3.5 text-muted-foreground" />
            <LockClosed v-else class="size-3.5 text-muted-foreground" />
            <template v-if="vault.status === 'none'">Not set up</template>
            <template v-else-if="eachUse && !unlocked">Asks for the password each time</template>
            <template v-else-if="unlocked">Unlocked</template>
            <template v-else>Locked</template>
          </span>
        </template>
        <template #description>
          <span class="block" data-testid="vault-details">
            <template v-if="vault.status === 'none'">Created when you add access keys · {{ vaultProfiles }}</template>
            <template v-else>
              <!-- The rows show each session's own timer: here only how many, so Lock / Forget sessions say what they drop. -->
              <span v-if="unlocked && vault.locksAt" data-testid="vault-locks-in">Locks in {{ formatRemaining(Date.parse(vault.locksAt) - now) }} · </span>
              <template v-else-if="unlocked && vault.autoLockMinutes === null">Stays unlocked until you lock it · </template>
              <template v-else-if="eachUse">Keys are decrypted only to make temporary credentials · </template>
              <template v-else-if="!unlocked">Encrypted until you unlock · </template>
              {{ vaultProfiles }}<template v-if="vault.sessions.length"> · {{ plural(vault.sessions.length, "active session", "active sessions") }}</template>
            </template>
          </span>
        </template>
        <Button
          v-if="eachUse && !unlocked && vault.sessions.length"
          variant="outline"
          size="sm"
          title="Forget the temporary credentials. The next use asks for the password again"
          data-testid="vault-forget"
          @click="lockVault"
        >
          Forget sessions
        </Button>
        <Button v-else-if="unlocked" variant="outline" size="sm" data-testid="vault-lock" @click="lockVault"><LockClosed class="size-3.5" /> Lock</Button>
        <Button v-else-if="vault.status === 'locked' && !eachUse" variant="outline" size="sm" data-testid="vault-unlock" @click="emit('unlock')">
          <LockOpen class="size-3.5" /> Unlock
        </Button>
      </SettingsRow>
      <SettingsRow title="Lock the vault" :info="lockHelp.info" data-testid="settings-vault-lock">
        <template #description><span data-testid="settings-vault-lock-help">{{ lockHelp.text }}</span></template>
        <NativeSelect :key="reverted" v-model="lockAfter" :options="lockOptions(lockAfter)" class="w-44" aria-label="Lock the vault" data-testid="settings-lock" />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection v-if="vault.status !== 'none'" title="Password and key" data-testid="settings-vault-opens">
      <SettingsRow title="Vault password" description="Asked for when MintKeep encrypts or decrypts your access keys. Never stored." data-testid="settings-vault-password">
        <Button variant="outline" size="sm" data-testid="vault-change-password" @click="emit('changePassword')">Change…</Button>
      </SettingsRow>
      <SettingsRow
        title="Vault key"
        :description="vault.keyNeeded ? 'Not on this computer. Unlocking asks for it.' : 'Set once. MintKeep keeps it on this computer and reads it in the background.'"
        data-testid="settings-vault-key"
      >
        <Button variant="outline" size="sm" :disabled="vault.keyNeeded" data-testid="vault-show-key" @click="emit('showKey')">Show…</Button>
        <Button variant="outline" size="sm" :disabled="vault.keyNeeded" data-testid="vault-change-key" @click="emit('changeKey')">Change…</Button>
      </SettingsRow>
      <template #note>MintKeep needs both to open the vault.</template>
    </SettingsSection>

    <SettingsSection v-if="vault.status !== 'none'" title="Start over">
      <SettingsRow title="Lost the password or vault key?" description="Start a new, empty vault. All that is in the old one is lost." data-testid="settings-vault-reset">
        <Button variant="outline" size="sm" data-testid="vault-lost" @click="resetOpen = true">Start a new vault…</Button>
      </SettingsRow>
    </SettingsSection>

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
    <ResetVaultDialog v-model:open="resetOpen" :store="store" />
  </div>
</template>
