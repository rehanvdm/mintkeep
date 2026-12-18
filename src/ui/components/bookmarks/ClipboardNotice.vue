<script setup lang="ts">
import { computed } from "vue";
import { BookmarkPlus, ClipboardPaste, X } from "lucide-vue-next";
import { describeConsoleUrl, suggestBookmarkName } from "../../../shared/consoleUrl";
import Button from "../ui/Button.vue";

const props = defineProps<{ url: string }>();
const emit = defineEmits<{ save: []; dismiss: [] }>();

const name = computed(() => suggestBookmarkName(props.url));
const region = computed(() => describeConsoleUrl(props.url).region);
</script>

<template>
  <div class="flex items-center gap-3 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-[13px] shadow-xs" data-testid="clipboard-notice">
    <ClipboardPaste class="size-4 shrink-0 text-brand" />
    <p class="min-w-0 flex-1 truncate">
      <span class="mr-1 text-muted-foreground">Console link on your clipboard:</span>
      <span class="font-medium" data-testid="clipboard-name">{{ name }}</span>
      <span v-if="region" class="text-muted-foreground"> · {{ region }}</span>
    </p>
    <Button size="sm" variant="outline" data-testid="clipboard-save" @click="emit('save')"><BookmarkPlus class="size-3.5" /> Save bookmark</Button>
    <Button size="icon" variant="ghost" class="size-7" aria-label="Dismiss" data-testid="clipboard-dismiss" @click="emit('dismiss')">
      <X class="size-4" />
    </Button>
  </div>
</template>
