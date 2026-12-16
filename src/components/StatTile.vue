<script setup lang="ts">
defineProps<{
  label: string
  value: string
  hint?: string
}>()
</script>

<template>
  <div class="card min-w-0 px-4 py-3.5">
    <div class="flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
      <slot name="icon" />
      {{ label }}
    </div>
    <div class="mt-1.5 truncate text-xl font-semibold tracking-tight tabular">
      {{ value }}
    </div>
    <div v-if="hint" class="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
      {{ hint }}
    </div>
  </div>
</template>
