<script setup lang="ts">
// The "CLI tools" tab of the main window.
import { computed, ref } from "vue";
import { TriangleAlert } from "lucide-vue-next";
import { agentToolsText, SERVICE_IDS, SERVICES, type ServiceId } from "../../../shared/tools";
import type { AppStore } from "../../composables/useAppState";
import { useToggleSet } from "../../composables/useToggleSet";
import { shortHome } from "@/lib/utils";
import SettingsRow from "../settings/SettingsRow.vue";
import SettingsSection from "../settings/SettingsSection.vue";
import Button from "../ui/Button.vue";
import CopyLine from "../ui/CopyLine.vue";
import LinkButton from "../ui/LinkButton.vue";
import ToolConfirmDialog from "./ToolConfirmDialog.vue";
import ToolRunLine from "./ToolRunLine.vue";
import ToolServiceRow from "./ToolServiceRow.vue";
import ToolsSetup from "./ToolsSetup.vue";

const props = defineProps<{ store: AppStore; now: number }>();
const emit = defineEmits<{ connect: [service: ServiceId]; unlock: [] }>();

const state = computed(() => props.store.state.value!);
const tools = computed(() => state.value.tools);
const connected = computed(() => SERVICE_IDS.filter((s) => tools.value.logins[s]));
/** The rules are in the vault: until it was open once, the page shows the defaults. */
const rulesUnknown = computed(() => connected.value.length > 0 && state.value.vault.status !== "none" && !state.value.agents.security);

const FIRST_RUNS = 20;
const allRuns = ref(false);
const runs = computed(() => (allRuns.value ? tools.value.runs : tools.value.runs.slice(0, FIRST_RUNS)));
const { isOpen, toggle } = useToggleSet();

const toolFolder = computed(() => state.value.cliTool.path.replace(/\/[^/]+$/, ""));
const pathLine = computed(() => `export PATH="${shortHome(toolFolder.value).replace(/^~/, "$HOME")}:$PATH"`);
const VM = { off: "Off. It starts with the next command.", starting: "Starting.", on: "Running. It stops a minute after the last command." };

const confirm = ref<"remove" | ServiceId>();
</script>

<template>
  <ToolsSetup v-if="tools.unsupported || tools.setup.status !== 'ready'" :store="store" :tools="tools" />
  <div v-else class="space-y-7" data-testid="tools-view">
    <div v-if="!state.cliTool.onPath" class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[13px]" data-testid="tools-path">
      <p class="flex items-center gap-2">
        <TriangleAlert class="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span><span class="font-medium">Your terminal can't find the commands.</span> Add this line to your shell profile, then open a new terminal.</span>
      </p>
      <CopyLine class="mt-2 ml-6" :store="store" :text="pathLine" what="the line" />
    </div>

    <SettingsSection title="Logins">
      <ToolServiceRow v-for="id in SERVICE_IDS" :id="id" :key="id" :store="store" :tools="tools" :now="now" @connect="emit('connect', id)" @disconnect="confirm = id" />
      <template #note>
        <template v-if="rulesUnknown">Your rules are in the vault. Until you unlock it, this page shows the defaults. <LinkButton data-testid="tools-unlock" @click="emit('unlock')">Unlock</LinkButton></template>
        <template v-else>
          <template v-if="connected.length">"Agents" is for commands that a coding agent runs. "You" is for all other commands.{{ " " }}</template>
          <LinkButton data-testid="tools-docs" @click="store.openLink('tools-docs')">How it works</LinkButton>
        </template>
      </template>
    </SettingsSection>

    <SettingsSection title="Activity">
      <div v-if="!tools.runs.length" class="px-4 py-3 text-[13px] text-muted-foreground" data-testid="tools-runs-empty">
        <template v-if="connected.length">
          <p>No commands yet. Try one in a terminal:</p>
          <CopyLine class="mt-2 max-w-sm text-foreground" :store="store" :text="SERVICES[connected[0]!].example" what="the command" />
        </template>
        <p v-else>No commands yet. Connect a login first.</p>
      </div>
      <ToolRunLine v-for="r in runs" :key="r.id" :run="r" :open="isOpen(r.id)" @toggle="toggle(r.id)" />
      <div v-if="runs.length < tools.runs.length" class="px-4 py-2 text-center">
        <LinkButton data-testid="tools-runs-all" @click="allRuns = true">Show all {{ tools.runs.length }}</LinkButton>
      </div>
      <template v-if="tools.runs.length" #note>The last 200 commands, until MintKeep quits.</template>
    </SettingsSection>

    <SettingsSection title="On this Mac">
      <SettingsRow v-if="connected.length" title="Tell your agents" description="Add this to your AGENTS.md or CLAUDE.md, so that agents use these commands." data-testid="tools-agents">
        <template #below><CopyLine :store="store" :text="agentToolsText(connected)" what="the text for your agents" prose /></template>
      </SettingsRow>
      <SettingsRow title="Sandbox" :description="VM[tools.vm]" info="A small virtual machine that only MintKeep can use. A command sees the folder you run it in, and the files that you name." data-testid="tools-sandbox">
        <Button v-if="tools.vm !== 'off'" variant="outline" size="sm" title="Commands that run now stop too" data-testid="tools-stop" @click="store.stopToolVm()">Stop</Button>
      </SettingsRow>
      <SettingsRow title="Remove the CLI tools" description="Deletes the sandbox and its commands. Your logins stay in the vault." data-testid="tools-remove-row">
        <Button variant="outline" size="sm" data-testid="tools-remove" @click="confirm = 'remove'">Remove…</Button>
      </SettingsRow>
    </SettingsSection>

    <ToolConfirmDialog v-model:what="confirm" :store="store" />
  </div>
</template>
