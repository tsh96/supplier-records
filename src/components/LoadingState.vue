<script setup lang="ts">
import AppSpinner from './AppSpinner.vue'

withDefaults(defineProps<{ label?: string }>(), { label: 'Loading…' })
</script>

<template>
  <p class="flex animate-appear items-center justify-center gap-2 px-4 py-10 text-sm text-zinc-500 dark:text-zinc-400" role="status">
    <AppSpinner class="size-4" /> {{ label }}
  </p>
</template>
