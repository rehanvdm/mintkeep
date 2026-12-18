<script setup lang="ts">
// `plain`: the check failed, and the user chose Firefox without containers.
import { computed } from "vue";
import { Check, ExternalLink, LoaderCircle, Plus } from "lucide-vue-next";
import type { HelpLink } from "../../shared/links";
import type { AppStore } from "../composables/useAppState";
import Button from "./ui/Button.vue";
import ErrorNote from "./ui/ErrorNote.vue";
import LinkButton from "./ui/LinkButton.vue";
import { useAttempt } from "./settings/useAttempt";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ plain: [] }>();
const { error, attempt } = useAttempt();

const settings = computed(() => props.store.state.value!.settings);
const found = computed(() => Boolean(settings.value.firefoxPath));
const ready = computed(() => found.value && settings.value.consoleBrowser === "firefox");
const check = props.store.firefoxCheck;
const failed = computed(() => (ready.value || check.value.checking ? undefined : check.value.failed));
const get = (link: HelpLink) => attempt(props.store.openLink(link));

const badge = "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums";
const done = "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400";
const todo = "bg-muted";
</script>

<template>
  <ol class="divide-y" data-testid="firefox-steps">
    <li class="flex items-center gap-3 px-4 py-3" data-testid="firefox-step-install">
      <span :class="[badge, found ? done : todo]"><Check v-if="found" class="size-3.5" aria-label="Done" /><template v-else>1</template></span>
      <div class="min-w-0 flex-1">
        <p class="font-medium">{{ found ? "Firefox is installed" : "Install Firefox" }}</p>
        <p v-if="!found" class="mt-0.5 text-[13px] text-muted-foreground">MintKeep finds it by itself.</p>
      </div>
      <Button v-if="!found" variant="outline" size="sm" aria-label="Get Firefox" data-testid="firefox-download-link" @click="get('firefox-download')">
        Get <ExternalLink class="size-3" />
      </Button>
    </li>
    <li class="px-4 py-3" data-testid="firefox-step-addon">
      <div class="flex items-center gap-3">
        <span :class="[badge, ready ? done : todo]"><Check v-if="ready" class="size-3.5" aria-label="Done" /><template v-else>2</template></span>
        <div class="min-w-0 flex-1">
          <p class="font-medium">Add “Open external links in a container”</p>
          <p class="mt-0.5 text-[13px] text-muted-foreground" aria-live="polite" data-testid="firefox-check-status">
            <template v-if="check.checking">Waiting for Firefox. This can take 30 seconds.</template>
            <template v-else-if="ready">Ready. The add-on works.</template>
            <template v-else-if="settings.consoleBrowser === 'firefox-plain'">MintKeep uses Firefox without containers. To turn them on, add this add-on. Then click Check.</template>
            <template v-else>Add it to Firefox if you have not already. Then click Check.</template>
          </p>
        </div>
        <Button v-if="!ready" variant="outline" size="sm" aria-label="Get the add-on “Open external links in a container”" data-testid="addon-container-link" @click="get('firefox-container-addon')">
          Get <ExternalLink class="size-3" />
        </Button>
        <Button :variant="ready ? 'ghost' : 'default'" size="sm" :disabled="check.checking" data-testid="firefox-check" @click="store.checkFirefox()">
          <LoaderCircle v-if="check.checking" class="size-3.5 animate-spin" />
          {{ ready || failed ? "Check again" : "Check" }}
        </Button>
      </div>
      <div v-if="!ready" class="mt-2.5 space-y-2.5 pl-9 text-[13px]">
        <ErrorNote v-if="failed" data-testid="firefox-check-failed">{{ failed.message }}</ErrorNote>
        <p class="text-muted-foreground" data-testid="firefox-check-why">
          Why we check: without the add-on, Firefox sends the sign-in link, with its AWS token, to your search engine. The check uses a link that has no token.
        </p>
        <div v-if="failed?.code === 'firefox_no_answer' && settings.consoleBrowser !== 'firefox-plain'">
          <LinkButton class="text-[13px]" data-testid="firefox-plain" @click="emit('plain')">Use Firefox without containers</LinkButton>
          <p class="mt-1 text-muted-foreground">MintKeep opens a normal link. Firefox then holds one AWS console sign-in at a time.</p>
        </div>
      </div>
    </li>
    <li class="flex items-center gap-3 px-4 py-3">
      <span :class="[badge, todo]"><Plus class="size-3.5" /></span>
      <div class="min-w-0 flex-1">
        <p class="font-medium">Optional: “Multi-Account Containers”</p>
        <p class="mt-0.5 text-[13px] text-muted-foreground">To see and manage the containers.</p>
      </div>
      <Button variant="outline" size="sm" aria-label="Get the add-on “Multi-Account Containers”" data-testid="addon-containers-link" @click="get('firefox-containers')">
        Get <ExternalLink class="size-3" />
      </Button>
    </li>
  </ol>
  <ErrorNote v-if="error" class="m-3" data-testid="firefox-steps-error">{{ error }}</ErrorNote>
</template>
