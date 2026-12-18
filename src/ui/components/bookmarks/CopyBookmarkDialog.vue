<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { CopyPlus, LoaderCircle, Search } from "lucide-vue-next";
import type { Bookmark } from "../../../shared/types";
import { normaliseConsoleUrl } from "../../../shared/consoleUrl";
import { accountName, buildListing, displayName, filterProfiles, NO_ORGANISATION, type Organisation } from "../../../shared/profileListing";
import type { AppStore } from "../../composables/useAppState";
import { useBusy } from "../../composables/useBusy";
import { showToast } from "../../composables/toasts";
import Button from "../ui/Button.vue";
import Checkbox from "../ui/Checkbox.vue";
import ErrorNote from "../ui/ErrorNote.vue";
import Input from "../ui/Input.vue";
import Modal from "../ui/Modal.vue";

const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{ store: AppStore; bookmark?: Bookmark }>();

const filter = ref("");
const picked = ref(new Set<string>());
const { busy, error, run } = useBusy();
watch(open, (o) => {
  if (!o) return;
  filter.value = "";
  picked.value = new Set();
  error.value = undefined;
});

const org = computed<Organisation>(() => props.store.state.value ?? NO_ORGANISATION);
const has = computed(() => new Set((props.store.state.value?.bookmarks ?? []).filter((b) => b.profile && b.url === props.bookmark?.url).map((b) => b.profile!)));
const groups = computed(() => {
  const partition = props.bookmark ? normaliseConsoleUrl(props.bookmark.url) : undefined;
  const fits = (props.store.state.value?.profiles ?? []).filter(
    (p) => p.canOpenConsole && (!partition?.ok || (p.partition ?? "aws") === partition.partition),
  );
  const found = filterProfiles(fits, filter.value, (p) => [accountName(org.value, p.accountId), org.value.profileMeta[p.name]?.exportAs]);
  return buildListing(found, org.value)
    .map((g) => ({ label: g.name ?? (org.value.groups.length ? "Not in a group" : "Profiles"), profiles: g.accounts.flatMap((a) => a.profiles) }))
    .filter((g) => g.profiles.length);
});

/** A retry after a failure skips the ones already copied. */
const todo = computed(() => [...picked.value].filter((n) => !has.value.has(n)));

function toggle(name: string, on: boolean) {
  const next = new Set(picked.value);
  if (on) next.add(name);
  else next.delete(name);
  picked.value = next;
}

function submit() {
  const b = props.bookmark;
  const targets = todo.value;
  if (!b || targets.length === 0) return;
  return run(async () => {
    let done = 0;
    for (const profile of targets) {
      const r = await props.store.saveBookmark({ name: b.name, url: b.url, profile });
      if (!r.ok) {
        error.value = done ? `Copied to ${done}, then stopped at ${profile}: ${r.message}` : r.message;
        return;
      }
      done++;
    }
    open.value = false;
    showToast({ kind: "info", title: `Copied ${b.name} to ${done} ${done === 1 ? "profile" : "profiles"}` });
  });
}
</script>

<template>
  <Modal
    v-model:open="open"
    :title="`Copy ${bookmark?.name ?? 'bookmark'}`"
    description="Each profile you tick gets its own pinned copy."
    class="w-[min(480px,calc(100vw-32px))]"
    data-testid="copy-bookmark-dialog"
  >
    <div class="relative mb-3">
      <Search class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input v-model="filter" class="pl-8" placeholder="Filter profiles" aria-label="Filter profiles" data-testid="copy-bookmark-filter" />
    </div>
    <p v-if="groups.length === 0" class="py-6 text-center text-[13px] text-muted-foreground">No profiles match.</p>
    <div class="space-y-3">
      <section v-for="g in groups" :key="g.label">
        <h3 class="mb-1 px-1 text-xs font-medium text-muted-foreground">{{ g.label }}</h3>
        <ul class="divide-y overflow-hidden rounded-lg border bg-card">
          <li v-for="p in g.profiles" :key="p.name">
            <label class="flex h-9 items-center gap-2.5 px-3 text-[13px]" data-testid="copy-bookmark-profile" :data-profile="p.name">
              <Checkbox
                :model-value="has.has(p.name) || picked.has(p.name)"
                :disabled="has.has(p.name)"
                @update:model-value="(on: boolean) => toggle(p.name, on)"
              />
              <span class="truncate">{{ displayName(org, p) }}</span>
              <span v-if="accountName(org, p.accountId)" class="truncate text-xs text-muted-foreground">{{ accountName(org, p.accountId) }}</span>
              <span v-if="has.has(p.name)" class="ml-auto shrink-0 text-xs text-muted-foreground">Has it</span>
            </label>
          </li>
        </ul>
      </section>
    </div>
    <ErrorNote v-if="error" class="mt-3" data-testid="copy-bookmark-error">{{ error }}</ErrorNote>
    <template #footer>
      <div class="ml-auto flex gap-2">
        <Button variant="outline" @click="open = false">Cancel</Button>
        <Button :disabled="busy || todo.length === 0" data-testid="copy-bookmark-save" @click="submit">
          <LoaderCircle v-if="busy" class="size-4 animate-spin" />
          <CopyPlus v-else class="size-4" />
          {{ todo.length ? `Copy to ${todo.length}` : "Copy" }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
