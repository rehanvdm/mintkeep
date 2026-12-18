<script setup lang="ts">
import { computed } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { previewChanged, type PreviewFile, type PreviewLine } from "../../shared/profilePreview";
import { DIFF, diffMark } from "@/lib/tones";

/** `open`: for a confirm dialog, where the change is the point. */
const props = defineProps<{ files: PreviewFile[]; open?: boolean }>();
const changed = computed(() => previewChanged(props.files));

type Row = { key: string; value?: string; secret?: true; mark?: "removed" | "added"; change?: string };
function rows(lines: PreviewLine[]): Row[] {
  return lines.flatMap((l): Row[] => {
    const row = { key: l.key, value: l.value, secret: l.secret, change: l.change };
    if (l.change === "changed") return [{ ...row, value: l.was, mark: "removed", change: "changed-from" }, { ...row, mark: "added" }];
    return [{ ...row, mark: l.change === "removed" ? "removed" : l.change === "added" ? "added" : undefined }];
  });
}
</script>

<template>
  <details class="group rounded-lg border px-3 py-2" :open="open" data-testid="all-settings">
    <summary class="flex cursor-default list-none items-center gap-1.5 text-[13px] font-medium select-none [&::-webkit-details-marker]:hidden">
      <ChevronRight class="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
      How this profile looks in your AWS files
      <span v-if="changed && !open" class="font-normal text-brand" data-testid="preview-changed">· with your unsaved changes</span>
    </summary>
    <div class="mt-2 space-y-3 pb-1">
      <div v-for="f in files" :key="f.file" :data-testid="`lines-${f.file}`">
        <div class="truncate text-[11px] text-muted-foreground" :title="f.path">{{ f.file === "config" ? "AWS config" : "Credentials file" }} · {{ f.path }}</div>
        <div v-for="g in f.sections" :key="g.section" class="selectable -mx-3 mt-1 font-mono text-[12px]" data-testid="preview-section">
          <div :class="['flex gap-2 px-3', g.renamed ? DIFF.added : DIFF.same]">
            <span class="w-2 shrink-0 select-none opacity-70">{{ diffMark(g.renamed ? "added" : undefined) }}</span>
            <span data-testid="preview-header">[{{ g.section }}]</span>
          </div>
          <div
            v-for="(l, i) in rows(g.lines)"
            :key="`${l.key}-${i}`"
            :class="['flex gap-2 px-3', l.mark ? DIFF[l.mark] : '']"
            :data-change="l.change"
            data-testid="preview-line"
          >
            <span class="w-2 shrink-0 select-none opacity-70">{{ diffMark(l.mark) }}</span>
            <span :class="['w-48 shrink-0 truncate', !l.mark && 'text-muted-foreground']">{{ l.key }}</span>
            <span v-if="l.secret" class="italic opacity-70" data-testid="line-secret">hidden</span>
            <span v-else class="min-w-0 break-all">{{ l.value || "(empty)" }}</span>
          </div>
        </div>
      </div>
    </div>
  </details>
</template>
