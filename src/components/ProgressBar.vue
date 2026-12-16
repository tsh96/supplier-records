<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  /** 0 to 1, or null while the size of the job is not known. */
  value: number | null
  label: string
}>()

const percent = computed(() => props.value === null
  ? null
  : Math.round(Math.min(1, Math.max(0, props.value)) * 100))
</script>

<template>
  <div>
    <div
      class="h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
      role="progressbar"
      :aria-label="label"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="percent ?? undefined"
    >
      <div
        v-if="percent === null"
        class="h-full w-2/5 animate-indeterminate rounded-full bg-indigo-500 motion-reduce:w-full motion-reduce:animate-none"
      />
      <div v-else class="h-full rounded-full bg-indigo-500 transition-[width] duration-300 motion-reduce:transition-none" :style="{ width: `${percent}%` }" />
    </div>
    <p v-if="$slots.default" class="mt-1.5 text-xs text-zinc-500 tabular dark:text-zinc-400">
      <slot />
    </p>
  </div>
</template>
