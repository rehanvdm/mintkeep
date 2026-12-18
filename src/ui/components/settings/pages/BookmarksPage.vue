<script setup lang="ts">
import { computed, ref } from "vue";
import { Bookmark as BookmarkIcon, BookmarkPlus, CopyPlus, Globe, Pencil, Search, Trash2 } from "lucide-vue-next";
import type { Bookmark } from "../../../../shared/types";
import { describeConsoleUrl } from "../../../../shared/consoleUrl";
import { colourOf } from "../../../../shared/colours";
import { bookmarkSections, NO_ORGANISATION, type Organisation } from "../../../../shared/profileListing";
import type { AppStore } from "../../../composables/useAppState";
import { showToast } from "../../../composables/toasts";
import { isMac } from "@/lib/utils";
import Button from "../../ui/Button.vue";
import Input from "../../ui/Input.vue";
import Kbd from "../../ui/Kbd.vue";
import CopyBookmarkDialog from "../../bookmarks/CopyBookmarkDialog.vue";

const props = defineProps<{ store: AppStore }>();
const emit = defineEmits<{ add: []; edit: [bookmark: Bookmark] }>();

const filter = ref("");
const org = computed<Organisation>(() => props.store.state.value ?? NO_ORGANISATION);
const bookmarks = computed(() => props.store.state.value?.bookmarks ?? []);
const shown = computed(() => {
  const terms = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  return bookmarks.value.filter((b) => {
    const h = `${b.name} ${b.profile ?? "global"} ${describeConsoleUrl(b.url).service?.name ?? ""}`.toLowerCase();
    return terms.every((t) => h.includes(t));
  });
});
const sections = computed(() => bookmarkSections(shown.value, props.store.state.value?.profiles ?? [], org.value));

function where(b: Bookmark): string {
  const info = describeConsoleUrl(b.url);
  return [info.service?.name ?? "Console", info.region ?? (info.service?.global ? "global" : "profile's region")].join(" · ");
}

async function remove(b: Bookmark) {
  const r = await props.store.deleteBookmark(b.id);
  if (!r.ok) showToast({ kind: "error", title: `Couldn't delete ${b.name}`, description: r.message });
}

const copyOpen = ref(false);
const copying = ref<Bookmark>();
function copy(b: Bookmark) {
  copying.value = b;
  copyOpen.value = true;
}

const profileColour = (name?: string) => {
  const c = name && org.value.profileMeta[name]?.colour;
  return c ? colourOf(c).hex : undefined;
};
const hoverOnly = "size-7 opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100";
</script>

<template>
  <div data-testid="bookmarks-page">
    <div class="mb-3 flex items-center gap-2">
      <div v-if="bookmarks.length > 6 || filter" class="relative flex-1">
        <Search class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input v-model="filter" class="pl-8" placeholder="Filter bookmarks" aria-label="Filter bookmarks" data-testid="bookmarks-filter" />
      </div>
      <span v-else class="flex-1 px-1 text-xs text-muted-foreground">{{ bookmarks.length }} {{ bookmarks.length === 1 ? "bookmark" : "bookmarks" }}</span>
      <Button data-testid="bookmarks-add" @click="emit('add')"><BookmarkPlus class="size-4" /> Add bookmark</Button>
    </div>

    <div v-if="bookmarks.length === 0" class="py-8 text-center" data-testid="bookmarks-empty">
      <div class="mx-auto mb-3 flex size-10 items-center justify-center rounded-lg border bg-card shadow-xs">
        <BookmarkIcon class="size-5 text-muted-foreground" />
      </div>
      <p class="font-medium">No bookmarks yet</p>
      <p class="mx-auto mt-1.5 max-w-sm text-[13px] leading-relaxed text-muted-foreground">
        Paste a console link anywhere in the app (<Kbd>{{ isMac ? "⌘" : "Ctrl" }}</Kbd><Kbd>V</Kbd>) or add one here.
      </p>
    </div>
    <p v-else-if="shown.length === 0" class="py-6 text-center text-[13px] text-muted-foreground">No bookmarks match.</p>

    <div class="space-y-5">
      <section v-for="sec in sections" :key="sec.label" data-testid="bookmark-section" :data-label="sec.label">
        <h3 class="mb-2 flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          <Globe v-if="sec.global" class="size-3" />
          {{ sec.label }}
        </h3>
        <div class="space-y-2.5">
          <div v-for="e in sec.entries" :key="e.profile ?? ''" data-testid="bookmark-group" :data-profile="e.profile ?? 'global'">
            <p v-if="e.profile" class="mb-1 flex min-w-0 items-center gap-1.5 px-1 text-xs">
              <span class="size-2 shrink-0 rounded-full" :class="!profileColour(e.profile) && 'bg-border'" :style="{ background: profileColour(e.profile) }" />
              <span class="truncate font-medium">{{ e.title }}</span>
              <span v-if="e.account" class="truncate text-muted-foreground">{{ e.account }}</span>
            </p>
            <ul class="divide-y overflow-hidden rounded-lg border bg-card">
              <li v-for="b in e.bookmarks" :key="b.id" class="group flex h-11 items-center gap-2.5 px-3" data-testid="bookmark-row" :data-name="b.name">
                <BookmarkIcon class="size-3.5 shrink-0 text-muted-foreground" />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-[13px] font-medium">{{ b.name }}</p>
                  <p class="selectable truncate text-[11px] text-muted-foreground" :title="b.url">{{ where(b) }}</p>
                </div>
                <Button variant="ghost" size="icon" :class="hoverOnly" :aria-label="`Edit ${b.name}`" title="Edit" data-testid="bookmark-edit" @click="emit('edit', b)">
                  <Pencil class="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  :class="hoverOnly"
                  :aria-label="`Copy ${b.name} to other profiles`"
                  title="Copy to other profiles"
                  data-testid="bookmark-copy"
                  @click="copy(b)"
                >
                  <CopyPlus class="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  :class="[hoverOnly, 'text-muted-foreground hover:text-destructive']"
                  :aria-label="`Delete ${b.name}`"
                  title="Delete"
                  data-testid="bookmark-delete"
                  @click="remove(b)"
                >
                  <Trash2 class="size-3.5" />
                </Button>
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>
    <CopyBookmarkDialog v-model:open="copyOpen" :store="store" :bookmark="copying" />
  </div>
</template>
