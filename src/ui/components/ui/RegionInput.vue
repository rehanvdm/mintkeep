<script setup lang="ts">
// Attributes and classes go to the Input.
import { useId } from "vue";
import { COMMON_REGIONS } from "../../../shared/sso";
import Input from "./Input.vue";

defineOptions({ inheritAttrs: false });
const model = defineModel<string>({ default: "" });
const listId = `mk-regions-${useId()}`;
</script>

<template>
  <Input v-model="model" :list="listId" spellcheck="false" autocomplete="off" v-bind="$attrs" />
  <datalist :id="listId">
    <option v-for="r in COMMON_REGIONS" :key="r" :value="r" />
  </datalist>
</template>
