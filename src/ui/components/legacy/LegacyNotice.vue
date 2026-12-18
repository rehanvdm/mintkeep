<script setup lang="ts">
import { computed } from "vue";
import { PackageOpen, X } from "lucide-vue-next";
import type { LegacyState } from "../../../shared/types";
import { plural } from "@/lib/utils";
import Button from "../ui/Button.vue";

const props = defineProps<{ legacy: LegacyState }>();
const emit = defineEmits<{ import: []; dismiss: [] }>();

const what = computed(() =>
  [
    props.legacy.profiles.length && plural(props.legacy.profiles.length, "profile with encrypted keys", "profiles with encrypted keys"),
    props.legacy.bookmarks && plural(props.legacy.bookmarks, "bookmark", "bookmarks"),
  ]
    .filter(Boolean)
    .join(" and "),
);
</script>

<template>
  <div class="flex items-center gap-3 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-[13px] shadow-xs" data-testid="legacy-notice">
    <PackageOpen class="size-4 shrink-0 text-brand" />
    <p class="min-w-0 flex-1">
      <span class="font-medium">From the old CloudGlance app:</span>
      <span class="ml-1 text-muted-foreground">{{ what }}.</span>
    </p>
    <Button size="sm" variant="outline" data-testid="legacy-import" @click="emit('import')">Import…</Button>
    <Button size="icon" variant="ghost" class="size-7" aria-label="Dismiss" data-testid="legacy-dismiss" @click="emit('dismiss')">
      <X class="size-4" />
    </Button>
  </div>
</template>
