<script setup lang="ts">
import { TriangleAlert } from "lucide-vue-next";
import type { CliStatus } from "../../shared/types";

defineProps<{ cli: CliStatus }>();
</script>

<template>
  <div
    v-if="cli.status !== 'ok'"
    class="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[13px]"
    data-testid="cli-notice"
  >
    <TriangleAlert class="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
    <div>
      <p class="font-medium">
        <template v-if="cli.status === 'missing'">AWS CLI v2 not found</template>
        <template v-else-if="cli.status === 'v1'">AWS CLI {{ cli.version }} is too old</template>
        <template v-else>The AWS CLI isn't working</template>
      </p>
      <p class="mt-0.5 text-muted-foreground">
        <template v-if="cli.status === 'error'">{{ cli.message }}. </template>
        Console sign-in uses the AWS CLI v2. Install it from
        <span class="selectable font-medium text-foreground">aws.amazon.com/cli</span>, then come back to this window.
      </p>
    </div>
  </div>
</template>
