<script setup lang="ts">
import { computed, ref } from "vue";
import { Check, ExternalLink, LoaderCircle, TriangleAlert } from "lucide-vue-next";
import type { SetAwsFilesRequest } from "../../../../shared/types";
import type { AppStore } from "../../../composables/useAppState";
import { shortHome } from "@/lib/utils";
import Button from "../../ui/Button.vue";
import ErrorNote from "../../ui/ErrorNote.vue";
import PathSetting from "../PathSetting.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";
import { useAttempt } from "../useAttempt";

const props = defineProps<{ store: AppStore }>();
const settings = computed(() => props.store.state.value!.settings);
const cli = computed(() => props.store.state.value!.cli);
const cliOk = computed(() => cli.value.status === "ok");
const cliProblem = computed(() => {
  const c = cli.value;
  if (c.status === "ok") return "";
  if (c.status === "v1") return `Version ${c.version} is too old: MintKeep needs version 2.`;
  if (c.status === "missing") return settings.value.awsCliSetting ? "That program can't be run." : "Not found. Install it, or choose where it is.";
  return `It isn't working: ${c.message}`;
});
const cliTool = computed(() => props.store.state.value!.cliTool);
const { error, attempt } = useAttempt();

const applyCli = (awsCli: string) => props.store.setTools({ awsCli });
/** setAwsFiles takes both paths: the one changed and the other as it is. */
const applyFile = (field: keyof SetAwsFilesRequest) => (path: string) =>
  props.store.setAwsFiles({ configFile: settings.value.awsConfigFile ?? "", credentialsFile: settings.value.awsCredentialsFile ?? "", [field]: path });

const toolBusy = ref(false);
async function installTool() {
  toolBusy.value = true;
  await attempt(props.store.installCliTool());
  toolBusy.value = false;
}
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="AWS CLI">
      <PathSetting id="aws-cli" title="Program" :saved="settings.awsCliSetting ?? ''" purpose="aws-cli" :store="store" :apply="applyCli">
        <template #badge>
          <span v-if="cliOk" class="flex items-center gap-1 text-[13px] font-normal text-emerald-600 dark:text-emerald-500" data-testid="settings-cli-status">
            <Check class="size-3.5" /> Version {{ cli.status === "ok" ? cli.version : "" }}
          </span>
        </template>
        <template v-if="!cliOk" #description>
          <span v-if="settings.awsCliSetting" class="selectable block truncate font-mono text-xs" :title="settings.awsCliSetting">{{ settings.awsCliSetting }}</span>
          <span class="flex items-center gap-1 text-amber-600 dark:text-amber-500" data-testid="settings-cli-status">
            <TriangleAlert class="size-3.5 shrink-0" /> {{ cliProblem }}
          </span>
        </template>
        <Button v-if="!cliOk" variant="outline" size="sm" data-testid="cli-install-link" @click="attempt(store.openLink('aws-cli-install'))">
          How to install <ExternalLink class="size-3" />
        </Button>
      </PathSetting>
    </SettingsSection>

    <SettingsSection title="Command-line tool">
      <SettingsRow title="mintkeep" data-testid="settings-cli-tool">
        <template #badge>
          <span v-if="cliTool.installed" class="flex items-center gap-1 text-[13px] font-normal text-emerald-600 dark:text-emerald-500" data-testid="settings-cli-tool-status">
            <Check class="size-3.5" /> Installed
          </span>
        </template>
        <template #description>
          <span class="selectable block truncate font-mono text-xs" :title="cliTool.path">{{ shortHome(cliTool.path) }}</span>
          <span v-if="!cliTool.installed" class="block" data-testid="settings-cli-tool-status">Not installed.</span>
          <span v-else-if="!cliTool.onPath" class="flex items-center gap-1 text-amber-600 dark:text-amber-500" data-testid="settings-cli-tool-path">
            <TriangleAlert class="size-3.5 shrink-0" /> Its folder isn't on your PATH: credential_process works, typing it doesn't.
          </span>
        </template>
        <!-- No Reinstall: the app rewrites the command on every start. -->
        <Button v-if="!cliTool.installed" variant="outline" size="sm" :disabled="toolBusy" data-testid="settings-cli-tool-install" @click="installTool">
          <LoaderCircle v-if="toolBusy" class="size-3.5 animate-spin" />
          Install
        </Button>
      </SettingsRow>
      <template #note>The AWS CLI and SDKs run it through <span class="selectable font-mono">credential_process</span> for vault profiles.</template>
    </SettingsSection>

    <SettingsSection title="AWS files" data-testid="settings-aws-files">
      <PathSetting id="aws-config" title="Config file" :saved="settings.awsConfigFile ?? ''" purpose="aws-config" :store="store" :apply="applyFile('configFile')" />
      <PathSetting
        id="aws-credentials"
        title="Credentials file"
        :saved="settings.awsCredentialsFile ?? ''"
        purpose="aws-credentials"
        :store="store"
        :apply="applyFile('credentialsFile')"
      />
      <template #note>
        A file that doesn't exist yet is created on the first save. Your terminal keeps its own files unless you set
        <span class="selectable font-mono">AWS_CONFIG_FILE</span> and <span class="selectable font-mono">AWS_SHARED_CREDENTIALS_FILE</span> there.
      </template>
    </SettingsSection>

    <ErrorNote v-if="error" data-testid="settings-error">{{ error }}</ErrorNote>
  </div>
</template>
