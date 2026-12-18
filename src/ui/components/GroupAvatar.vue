<script setup lang="ts">
import { computed } from "vue";
import { groupColour, initials, type ColourId } from "../../shared/colours";

const props = withDefaults(defineProps<{ group: { id: string; name: string; colour?: ColourId; image?: string }; size?: number }>(), { size: 20 });
const colour = computed(() => groupColour(props.group));
const text = computed(() => initials(props.group.name));
// The ring sits inside the avatar's box, so it lines up with initials avatars; the padding gap shows the card behind.
const imageStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  ...(props.group.colour && { padding: "1px", border: `1px solid ${colour.value.hex}` }),
}));
</script>

<template>
  <img
    v-if="group.image"
    :src="group.image"
    alt=""
    :class="['shrink-0 rounded-md object-cover', !group.colour && 'ring-1 ring-black/10 dark:ring-white/15']"
    :style="imageStyle"
    data-testid="group-avatar"
    data-kind="image"
    :data-colour="group.colour"
  />
  <span
    v-else
    aria-hidden="true"
    class="flex shrink-0 items-center justify-center rounded-md leading-none font-semibold select-none"
    :style="{ width: `${size}px`, height: `${size}px`, background: colour.hex, color: colour.fg, fontSize: `${Math.round(size * (text.length > 1 ? 0.4 : 0.5))}px` }"
    data-testid="group-avatar"
    data-kind="initials"
    :data-colour="colour.id"
    >{{ text }}</span
  >
</template>
