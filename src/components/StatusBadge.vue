<script setup lang="ts">
import IconCheck from '~icons/lucide/check'
import IconClock from '~icons/lucide/clock'

defineProps<{ paid: boolean }>()
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset"
    :class="paid
      ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/15 dark:bg-emerald-500/10 dark:text-emerald-400 dark:ring-emerald-400/20'
      : 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20'"
  >
    <IconCheck v-if="paid" class="size-3" />
    <IconClock v-else class="size-3" />
    {{ paid ? 'Paid' : 'Unpaid' }}
  </span>
</template>
