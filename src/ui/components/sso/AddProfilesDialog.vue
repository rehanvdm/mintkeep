<script setup lang="ts">
// Access keys, roles and duplicate have their own dialogs: picking one emits `choose` and the app swaps dialogs.
import { computed, reactive, ref, watch } from "vue";
import { ArrowLeft, Building2, ChevronRight, CopyPlus, KeyRound, LoaderCircle, Plus, Repeat } from "lucide-vue-next";
import type { SsoAccount, SsoSessionSummary } from "../../../shared/types";
import { isValidRegion, loginKey } from "../../../shared/sso";
import { canDuplicate } from "../../../shared/profileListing";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { cn, shortUrl, ssoLoginLabel } from "@/lib/utils";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import RegionInput from "../ui/RegionInput.vue";
import Modal from "../ui/Modal.vue";
import RadioDot from "../ui/RadioDot.vue";
import SsoAccountPicker from "./SsoAccountPicker.vue";
import SsoSessionForm from "./SsoSessionForm.vue";
import { selectionProblems, selectionToProfiles, type Selection } from "./selection";
import { sessionDraftProblems, type SessionDraft } from "./sessionDraft";
import SsoSignIn from "./SsoSignIn.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ choose: [method: "keys" | "role" | "duplicate"] }>();

type Step = "method" | "session" | "sign-in" | "accounts";
const NEW = "\u0000new";

const METHODS = [
  {
    id: "sso",
    icon: Building2,
    tone: "bg-sky-500/10 text-sky-600 dark:text-sky-300",
    title: "IAM Identity Center (SSO)",
    text: "Sign in through your access portal and pick accounts and roles.",
  },
  {
    id: "keys",
    icon: KeyRound,
    tone: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
    title: "Access keys",
    text: "An IAM user's access key ID and secret, stored encrypted.",
  },
  {
    id: "role",
    icon: Repeat,
    tone: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
    title: "Role",
    text: "Assume an IAM role using one of your profiles.",
  },
  {
    id: "duplicate",
    icon: CopyPlus,
    tone: "bg-muted text-muted-foreground",
    title: "Duplicate a profile",
    text: "Copy one of your profiles and change what differs.",
  },
] as const;
const methods = computed(() => METHODS.filter((m) => m.id !== "duplicate" || (props.store.state.value?.profiles ?? []).some(canDuplicate)));

function chooseMethod(id: (typeof METHODS)[number]["id"]) {
  if (id === "sso") return chooseSso();
  open.value = false;
  emit("choose", id);
}

const step = ref<Step>("method");
const choice = ref<string>(NEW);
const draft = reactive<SessionDraft>({ startUrl: "", region: "", name: "" });
const showErrors = ref(false);
const { busy, error, run } = useBusy();
const sessionName = ref<string>();
const signInError = ref<string>();
const signInReason = ref<string>();
const accounts = ref<SsoAccount[]>();
const selection = ref<Selection>({});
const region = ref("");
/** Bumped when the user moves on: an answer that was asked for before that is dropped. */
let asked = 0;

const sessions = computed(() => props.store.state.value?.ssoSessions ?? []);
const profiles = computed(() => props.store.state.value?.profiles ?? []);
const session = computed<SsoSessionSummary | undefined>(() => sessions.value.find((s) => s.name === sessionName.value));
const waiting = computed(() => Boolean(sessionName.value && props.store.signingIn.has(loginKey({ session: sessionName.value }))));
const problems = computed(() => selectionProblems(selection.value, profiles.value.map((p) => p.name)));
const selectedCount = computed(() => Object.keys(selection.value).length);
const canCreate = computed(() => selectedCount.value > 0 && problems.value.size === 0 && isValidRegion(region.value) && !busy.value);

const title = computed(() => (step.value === "method" ? "Add profiles" : step.value === "accounts" ? "Choose accounts and roles" : "Add SSO profiles"));
const description = computed(() => {
  if (step.value === "method") return "How do you sign in to AWS?";
  if (step.value === "session") return "Which AWS access portal do you sign in with?";
  if (step.value === "accounts" && accounts.value) {
    const n = accounts.value.length;
    return `${sessionName.value} · ${n} ${n === 1 ? "account" : "accounts"}. Each role you tick becomes a profile.`;
  }
  return sessionName.value ?? "";
});

watch(open, (o) => {
  if (o) start();
  // Closing the dialog stops a sign-in that's still waiting for the browser.
  else if (waiting.value && sessionName.value) props.store.cancelSsoLogin({ session: sessionName.value });
});

function start() {
  Object.assign(draft, { startUrl: "", region: "", name: "" });
  showErrors.value = false;
  error.value = signInError.value = signInReason.value = undefined;
  accounts.value = undefined;
  selection.value = {};
  sessionName.value = undefined;
  asked++;
  step.value = "method";
}

function chooseSso() {
  choice.value = sessions.value[0]?.name ?? NEW;
  error.value = undefined;
  step.value = "session";
}

function continueSession() {
  error.value = undefined;
  if (choice.value !== NEW) return void goToSession(choice.value);
  showErrors.value = true;
  if (Object.keys(sessionDraftProblems(draft, sessions.value.map((s) => s.name))).length) return;
  return run(async () => {
    const r = await props.store.saveSsoSession({ name: draft.name, startUrl: draft.startUrl, region: draft.region, create: true });
    // Not awaited: loading the accounts is no part of the save.
    if (r.ok) void goToSession(draft.name);
    else error.value = r.message;
  });
}

async function goToSession(name: string) {
  // Ticks and sign-in messages belong to one session.
  if (name !== sessionName.value) {
    selection.value = {};
    signInError.value = signInReason.value = undefined;
  }
  sessionName.value = choice.value = name;
  region.value = session.value?.region ?? "";
  if (session.value?.login.status === "signed-in") return loadAccounts();
  step.value = "sign-in";
}

async function signIn() {
  if (!sessionName.value) return;
  signInError.value = undefined;
  const mine = ++asked;
  const r = await props.store.ssoLogin({ session: sessionName.value }, { quiet: true });
  if (!open.value || mine !== asked) return;
  if (r.ok) await loadAccounts();
  else if (r.code !== "cancelled") signInError.value = r.message;
}

async function loadAccounts() {
  if (!sessionName.value) return;
  step.value = "accounts";
  accounts.value = undefined;
  error.value = undefined;
  const mine = ++asked;
  const r = await props.store.listSsoAccounts(sessionName.value);
  if (!open.value || mine !== asked) return;
  if (r.ok) {
    accounts.value = r.accounts;
  } else if (r.code === "sso_login_required") {
    // Also a session that renews itself: listing accounts needs a fresh access token.
    signInReason.value = "Sign in again to load your accounts.";
    step.value = "sign-in";
  } else {
    error.value = r.message;
  }
}

function create() {
  const name = sessionName.value;
  if (!name || !canCreate.value) return;
  return run(async () => {
    const r = await props.store.createSsoProfiles({ session: name, region: region.value, profiles: selectionToProfiles(selection.value) });
    if (!r.ok) return void (error.value = r.message);
    open.value = false;
  });
}

const canGoBack = computed(
  () => step.value === "session" || step.value === "accounts" || (step.value === "sign-in" && !waiting.value),
);
const showFooter = computed(() => step.value === "method" || step.value === "session" || canGoBack.value || (step.value === "accounts" && Boolean(accounts.value)));

function back() {
  asked++;
  error.value = undefined;
  step.value = step.value === "session" ? "method" : "session";
}

const optionClass = (active: boolean) =>
  cn(
    "flex w-full items-center gap-3 rounded-lg border bg-card px-3.5 py-3 text-left shadow-xs transition-colors",
    active ? "border-brand ring-[3px] ring-brand/15" : "hover:bg-accent/60",
  );
</script>

<template>
  <Modal v-model:open="open" :title="title" :description="description" :class="step === 'accounts' ? 'w-[min(680px,calc(100vw-32px))]' : ''" data-testid="add-dialog">
    <div v-if="step === 'method'" class="space-y-2.5" data-testid="add-method">
      <button v-for="m in methods" :key="m.id" :class="optionClass(false)" :data-testid="`method-${m.id}`" @click="chooseMethod(m.id)">
        <div :class="cn('flex size-9 shrink-0 items-center justify-center rounded-lg', m.tone)">
          <component :is="m.icon" class="size-4.5" />
        </div>
        <div class="min-w-0 flex-1">
          <p class="font-medium">{{ m.title }}</p>
          <p class="text-[13px] text-muted-foreground">{{ m.text }}</p>
        </div>
        <ChevronRight class="size-4 text-muted-foreground" />
      </button>
    </div>

    <div v-else-if="step === 'session'" class="space-y-2.5" data-testid="add-session">
      <button
        v-for="s in sessions"
        :key="s.name"
        :class="optionClass(choice === s.name)"
        role="radio"
        :aria-checked="choice === s.name"
        data-testid="session-option"
        :data-session="s.name"
        @click="choice = s.name"
        @dblclick="continueSession"
      >
        <RadioDot :checked="choice === s.name" />
        <div class="min-w-0 flex-1">
          <p class="font-medium">{{ s.name }}</p>
          <p class="truncate font-mono text-xs text-muted-foreground">{{ shortUrl(s.startUrl) }} · {{ s.region }}</p>
        </div>
        <span class="shrink-0 text-xs text-muted-foreground">
          {{ ssoLoginLabel(s.login) }}
        </span>
      </button>
      <div :class="cn(optionClass(choice === NEW), 'block p-0')">
        <button
          v-if="sessions.length"
          class="flex w-full items-center gap-3 px-3.5 py-3 text-left"
          role="radio"
          :aria-checked="choice === NEW"
          data-testid="session-option-new"
          @click="choice = NEW"
        >
          <RadioDot :checked="choice === NEW" />
          <Plus class="size-4 text-muted-foreground" />
          <span class="font-medium">A different access portal</span>
        </button>
        <div v-if="choice === NEW" :class="cn('px-3.5 pb-4', sessions.length ? 'border-t pt-4' : 'pt-4')">
          <SsoSessionForm v-model="draft" :show-errors="showErrors" :taken-names="sessions.map((s) => s.name)" @keydown.enter="continueSession" />
        </div>
      </div>
    </div>

    <SsoSignIn
      v-else-if="step === 'sign-in' && session"
      :session="session"
      :waiting="waiting"
      :error="signInError"
      :reason="signInReason"
      @sign-in="signIn"
      @cancel="store.cancelSsoLogin({ session: session.name })"
    />

    <template v-else-if="step === 'accounts' && session">
      <div v-if="!accounts && !error" class="space-y-3" data-testid="accounts-loading">
        <div class="flex items-center gap-2 text-[13px] text-muted-foreground">
          <LoaderCircle class="size-4 animate-spin" /> Loading your accounts from {{ shortUrl(session.startUrl) }}…
        </div>
        <div v-for="i in 3" :key="i" class="overflow-hidden rounded-lg border bg-card">
          <div class="h-8 border-b bg-muted/40" />
          <div v-for="j in 2" :key="j" class="flex h-10 items-center gap-3 px-3">
            <div class="size-4 animate-pulse rounded bg-muted" />
            <div class="h-3 animate-pulse rounded bg-muted" :style="{ width: `${100 + ((i * j * 41) % 90)}px` }" />
          </div>
        </div>
      </div>
      <SsoAccountPicker v-else-if="accounts" v-model="selection" :accounts="accounts" :profiles="profiles" :session="session" :problems="problems" />
    </template>

    <ErrorNote v-if="error" class="mt-3 first:mt-0" data-testid="add-error">
      <span class="flex items-start gap-2">
        <span class="flex-1">{{ error }}</span>
        <button v-if="step === 'accounts' && !accounts" class="font-medium text-brand hover:underline" @click="loadAccounts">Retry</button>
      </span>
    </ErrorNote>

    <template v-if="showFooter" #footer>
      <Button v-if="canGoBack" variant="ghost" data-testid="add-back" @click="back">
        <ArrowLeft class="size-4" /> Back
      </Button>
      <div class="ml-auto flex items-center gap-3">
        <template v-if="step === 'accounts' && accounts">
          <label class="flex items-center gap-2 text-[13px] text-muted-foreground">
            Region for new profiles
            <RegionInput
              v-model="region"
              class="h-7 w-32 font-mono text-xs"
              :aria-invalid="!isValidRegion(region)"
              data-testid="new-profiles-region"
            />
          </label>
          <Button :disabled="!canCreate" data-testid="create-profiles" @click="create">
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            {{ selectedCount === 0 ? "Create profiles" : `Create ${selectedCount} ${selectedCount === 1 ? "profile" : "profiles"}` }}
          </Button>
        </template>
        <Button v-if="step === 'method'" variant="outline" @click="open = false">Cancel</Button>
        <Button v-if="step === 'session'" :disabled="busy" data-testid="session-continue" @click="continueSession">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          Continue
        </Button>
      </div>
    </template>
  </Modal>
</template>
