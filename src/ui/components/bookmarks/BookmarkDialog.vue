<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { BookmarkPlus, Globe, LoaderCircle, MapPin } from "lucide-vue-next";
import type { Bookmark } from "../../../shared/types";
import { describeConsoleUrl, normaliseConsoleUrl, partitionName, suggestBookmarkName } from "../../../shared/consoleUrl";
import { pickerGroups } from "../../../shared/profileListing";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import Button from "../ui/Button.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Input from "../ui/Input.vue";
import Modal from "../ui/Modal.vue";
import NativeSelect from "../ui/NativeSelect.vue";

/** What the dialog opens with: an existing bookmark to edit, or a link / profile for a new one. */
export type BookmarkDraft = Partial<Bookmark>;

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; draft?: BookmarkDraft }>();

const url = ref("");
const name = ref("");
const profile = ref<string | null>(null);
/** The name follows the link until the user types one. */
const nameTouched = ref(false);
const showErrors = ref(false);
const { busy, error, run } = useBusy();
const urlInput = ref<InstanceType<typeof Input>>();
const nameInput = ref<InstanceType<typeof Input>>();

const editing = computed(() => Boolean(props.draft?.id));
const link = computed(() => normaliseConsoleUrl(url.value));
const info = computed(() => (link.value.ok ? describeConsoleUrl(link.value.url) : undefined));
const profiles = computed(() => props.store.state.value?.profiles.filter((p) => p.canOpenConsole) ?? []);
const profileOptions = computed(() => {
  const partition = link.value.ok ? link.value.partition : undefined;
  const fits = profiles.value.filter((p) => !partition || (p.partition ?? "aws") === partition);
  const s = props.store.state.value;
  const opts: { value: string | null; label: string; group?: string }[] = [{ value: null, label: "Any profile (global)" }];
  if (s) {
    const groups = pickerGroups(fits, s, s.sessions.map((x) => x.profile), s.recents.map((r) => r.profile));
    for (const g of groups) for (const p of g.profiles) opts.push({ value: p.name, label: p.name, group: g.label });
  }
  // Keep a pinned profile that no longer fits visible, so the problem shows instead of a silent change.
  if (profile.value && !fits.some((p) => p.name === profile.value)) opts.push({ value: profile.value, label: profile.value });
  return opts;
});
const nameProblem = computed(() => (name.value.trim() ? undefined : "Give the bookmark a name"));
const urlProblem = computed(() => (link.value.ok ? undefined : link.value.message));

watch(link, (l) => {
  if (l.ok && !nameTouched.value) name.value = suggestBookmarkName(l.url);
});

watch(open, async (o) => {
  if (!o) return;
  const d = props.draft ?? {};
  url.value = d.url ?? "";
  profile.value = d.profile ?? null;
  name.value = d.name ?? (d.url && normaliseConsoleUrl(d.url).ok ? suggestBookmarkName(d.url) : "");
  nameTouched.value = Boolean(d.name);
  showErrors.value = false;
  error.value = undefined;
  await nextTick();
  if (d.url) {
    nameInput.value?.focus();
    nameInput.value?.el?.select();
  } else urlInput.value?.focus();
});

function submit() {
  showErrors.value = true;
  if (nameProblem.value || urlProblem.value) return;
  return run(async () => {
    const r = await props.store.saveBookmark({ id: props.draft?.id, name: name.value, url: url.value, profile: profile.value ?? undefined });
    if (!r.ok) {
      error.value = r.message;
      return;
    }
    open.value = false;
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="editing ? 'Edit bookmark' : 'Add bookmark'"
    description="Paste a link to any AWS console page."
    class="w-[min(520px,calc(100vw-32px))]"
    data-testid="bookmark-dialog"
  >
    <form class="space-y-4" @submit.prevent="submit">
      <label class="block">
        <span class="text-[13px] font-medium">Console link</span>
        <Input
          ref="urlInput"
          v-model="url"
          class="mt-1.5 font-mono text-[12px]"
          placeholder="https://eu-west-1.console.aws.amazon.com/lambda/home?region=eu-west-1#/functions"
          spellcheck="false"
          autocomplete="off"
          :aria-invalid="Boolean(showErrors && urlProblem)"
          data-testid="bookmark-url"
        />
        <span v-if="showErrors && urlProblem" class="mt-1 block text-xs text-destructive" data-testid="bookmark-url-error">{{ urlProblem }}</span>
        <span v-else-if="link.ok" class="mt-1.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground" data-testid="bookmark-preview">
          <span class="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">{{ info?.service?.name ?? "Console" }}</span>
          <span class="flex items-center gap-1">
            <MapPin v-if="info?.region" class="size-3" /><Globe v-else class="size-3" />
            {{ info?.region ?? (info?.service?.global ? "Global" : "Profile's region") }}
          </span>
          <span v-if="link.partition !== 'aws'" class="rounded border px-1 py-px">{{ partitionName(link.partition) }}</span>
        </span>
      </label>

      <label class="block">
        <span class="text-[13px] font-medium">Name</span>
        <Input
          ref="nameInput"
          v-model="name"
          class="mt-1.5"
          maxlength="80"
          autocomplete="off"
          :aria-invalid="Boolean(showErrors && nameProblem)"
          data-testid="bookmark-name"
          @input="nameTouched = true"
        />
        <span v-if="showErrors && nameProblem" class="mt-1 block text-xs text-destructive">{{ nameProblem }}</span>
      </label>

      <label class="block">
        <span class="text-[13px] font-medium">Profile</span>
        <NativeSelect v-model="profile" :options="profileOptions" class="mt-1.5" data-testid="bookmark-profile" />
        <span v-if="link.ok && !info?.region && !info?.service?.global" class="mt-1 block text-xs text-muted-foreground">
          No region in the link, so it opens in the profile's region.
        </span>
      </label>

      <ErrorNote v-if="error" data-testid="bookmark-error">{{ error }}</ErrorNote>
      <button type="submit" class="hidden" />
    </form>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy" data-testid="bookmark-save" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <BookmarkPlus v-else class="size-4" />
          {{ editing ? "Save" : "Add bookmark" }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
