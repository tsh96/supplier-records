<script setup lang="ts">
import { computed } from 'vue'
import AppSpinner from './AppSpinner.vue'

const props = defineProps<{
  label: string
  value: string
  hint?: string
  /** The value is not known yet: a placeholder stands in for it. */
  loading?: boolean
  /** The value shown may change shortly, once a load or a save finishes. */
  updating?: boolean
}>()

/**
 * A number shrinks to fit its tile instead of being cut off: its width in em
 * is estimated (tabular digits and signs about 0.62em, separators about 0.3em) and the
 * font sized against the tile's width. Text, such as a name, stays full size
 * and truncates.
 */
const fitted = computed(() => {
  if (!/^[-−+]?[\d,.]+$/.test(props.value))
    return undefined
  let ems = 0
  for (const char of props.value) {
    ems += /[\d+−-]/.test(char)
      ? 0.62
      : 0.3
  }
  return { fontSize: `clamp(0.6875rem, calc(94cqi / ${ems.toFixed(2)}), 1.25rem)` }
})
</script>

<template>
  <div class="card @container min-w-0 px-4 py-3.5" :aria-busy="loading || updating || undefined">
    <div class="flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
      <slot name="icon" />
      <span class="min-w-0 truncate">{{ label }}</span>
      <span v-if="updating && !loading" class="ml-auto animate-appear" title="Updating…">
        <AppSpinner class="size-3" />
        <span class="sr-only">Updating</span>
      </span>
    </div>
    <template v-if="loading">
      <div class="mt-1.5 flex h-7 animate-appear items-center" aria-hidden="true">
        <span class="h-4 w-28 max-w-full animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-700/60" />
      </div>
      <div v-if="hint !== undefined" class="mt-0.5 flex h-4 animate-appear items-center" aria-hidden="true">
        <span class="h-2.5 w-16 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
      </div>
      <span class="sr-only">Loading</span>
    </template>
    <template v-else>
      <div class="mt-1.5 h-7 truncate text-xl leading-7 font-semibold tracking-tight tabular" :style="fitted" :title="fitted ? value : undefined">
        {{ value }}
      </div>
      <div v-if="hint" class="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
        {{ hint }}
      </div>
    </template>
  </div>
</template>
