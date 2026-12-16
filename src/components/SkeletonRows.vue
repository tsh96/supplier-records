<script setup lang="ts">
// Placeholder rows for a list whose shape is known while its rows load.
withDefaults(defineProps<{ rows?: number, label?: string }>(), { rows: 3, label: 'Loading…' })

const widths = [55, 38, 66, 47, 30]
</script>

<template>
  <div class="animate-appear divide-y divide-zinc-100 dark:divide-zinc-800" role="status">
    <span class="sr-only">{{ label }}</span>
    <div v-for="i in rows" :key="i" class="flex items-center gap-4 px-4 py-3" aria-hidden="true">
      <div class="min-w-0 flex-1 space-y-2">
        <div class="h-3 animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-700/60" :style="{ width: `${widths[(i - 1) % widths.length]}%` }" />
        <div class="h-2.5 w-1/4 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
      </div>
      <div class="h-3 w-20 animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-700/60" />
    </div>
  </div>
</template>
