<script lang="ts">
import { ref } from "vue";
/** "Add it in install prompts": kept while the app runs, whichever page is open. */
const includeGuard = ref(true);
</script>

<script setup lang="ts">
import { Copy } from "lucide-vue-next";
import type { AgentText } from "../../../../shared/agents";
import type { AppStore } from "../../../composables/useAppState";
import { useToggleSet } from "../../../composables/useToggleSet";
import { TONE } from "@/lib/tones";
import Badge from "../../ui/Badge.vue";
import Button from "../../ui/Button.vue";
import Switch from "../../ui/Switch.vue";
import AgentTextView from "../AgentTextView.vue";
import SettingsRow from "../SettingsRow.vue";
import SettingsSection from "../SettingsSection.vue";

defineProps<{ store: AppStore }>();

const OUTDATED = "The agent keeps a copy, which can get outdated after an update. Copy the install prompt again then.";
const WAYS: { id: string; title: string; description: string; info?: string; prompt: AgentText; text: AgentText; file: string; what: string }[] = [
  {
    id: "mcp",
    title: "MCP server",
    description: "Claude Code, Codex, Cursor and other agents. It runs from this app, so it stays current.",
    prompt: "mcp-prompt",
    text: "mcp-config",
    file: "mcpServers · for apps that can't run commands, like Claude Desktop",
    what: "the MCP config",
  },
  { id: "skill", title: "Skill", description: "Claude Code and other agents with skills.", info: OUTDATED, prompt: "skill-prompt", text: "skill", file: "SKILL.md", what: "the skill" },
  { id: "md", title: "AGENTS.md snippet", description: "Other agents. The agent adds it to the project it works in.", info: OUTDATED, prompt: "agents-md-prompt", text: "agents-md", file: "AGENTS.md", what: "the AGENTS.md snippet" },
];
const TOOLS = [
  { name: "list_profiles", what: "Which profiles exist, which are ready, and which the agent may use." },
  { name: "profile_status", what: "One profile, the same way." },
  { name: "request_access", what: "Asks you for a profile here, with the agent's reason." },
  { name: "open_console", what: "Opens the AWS console for a profile in your browser." },
];
const { isOpen, toggle } = useToggleSet();
</script>

<template>
  <div class="space-y-7">
    <SettingsSection title="Connect an agent">
      <SettingsRow
        title="Add the guard hook in install prompts"
        description="Agents with hooks (Claude Code, Cursor, Gemini CLI and others) install it."
        info="The guard hook blocks the agent from reading the files in ~/.aws and from commands that print credentials or tokens, so AWS access goes through MintKeep and --profile."
        data-testid="agent-prompt-guard"
      >
        <Switch v-model="includeGuard" aria-label="Add the guard hook in install prompts" data-testid="agent-prompt-guard-switch" />
      </SettingsRow>
      <SettingsRow v-for="w in WAYS" :key="w.id" :title="w.title" :description="w.description" :info="w.info" :data-testid="`agent-setup-${w.id}`">
        <template v-if="w.id === 'mcp'" #badge>
          <Badge :class="['font-normal', TONE.ok]" data-testid="agent-setup-recommended">Recommended</Badge>
        </template>
        <Button variant="outline" size="sm" :aria-expanded="isOpen(w.id)" data-testid="agent-setup-show" @click="toggle(w.id)">
          {{ isOpen(w.id) ? "Hide" : "Show" }}
        </Button>
        <Button variant="outline" size="sm" data-testid="agent-setup-copy" @click="store.copyAgentText(w.prompt, 'the install prompt', includeGuard)">
          <Copy class="size-3.5" /> Copy install prompt
        </Button>
        <template v-if="isOpen(w.id)" #below>
          <div class="space-y-3">
            <AgentTextView :store="store" :text="w.prompt" :guard="includeGuard" what="the install prompt" file="Install prompt" />
            <AgentTextView :store="store" :text="w.text" :what="w.what" :file="w.file" />
            <p v-if="w.id === 'mcp'" class="text-xs text-muted-foreground">
              Tools:
              <template v-for="(t, i) in TOOLS" :key="t.name">{{ i ? ", " : "" }}<span class="cursor-help font-mono" :title="t.what" data-testid="mcp-tool">{{ t.name }}</span></template>.
              None of them returns credentials.
            </p>
          </div>
        </template>
      </SettingsRow>
      <template #note>Paste the install prompt into the agent. It tells you what it will run and change, and waits for your yes.</template>
    </SettingsSection>
  </div>
</template>
