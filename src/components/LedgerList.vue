<script setup lang="ts">
import type { LedgerRecord } from '../../shared/types.ts'
import IconChevron from '~icons/lucide/chevron-right'
import { formatCents, formatDate } from '~/lib/format.ts'
import { isPaid, isPending } from '../../shared/types.ts'
import StatusBadge from './StatusBadge.vue'

defineProps<{ rows: LedgerRecord[] }>()
defineEmits<{ open: [id: string] }>()
</script>

<template>
  <ul class="card divide-y divide-zinc-100 overflow-clip dark:divide-zinc-800">
    <li v-for="record in rows" :key="record.id">
      <button
        type="button"
        class="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50 focus-visible:bg-zinc-50 focus-visible:outline-none active:bg-zinc-100 dark:hover:bg-zinc-800/50 dark:focus-visible:bg-zinc-800/50"
        @click="$emit('open', record.id)"
      >
        <div class="min-w-0 flex-1">
          <div class="flex items-baseline justify-between gap-3">
            <span class="truncate font-medium" :class="{ 'text-zinc-400 italic': !record.invoiceNo }">
              {{ record.invoiceNo || 'No invoice no.' }}
            </span>
            <span class="shrink-0 font-semibold tabular">{{ formatCents(record.invoiceAmount) }}</span>
          </div>
          <div class="mt-1 flex items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
            <span class="tabular">{{ formatDate(record.invoiceDate) || 'No date' }}</span>
            <StatusBadge v-if="isPaid(record) || isPending(record)" :paid="isPaid(record)" />
          </div>
          <div v-if="isPaid(record)" class="mt-1 truncate text-xs text-zinc-500 tabular dark:text-zinc-400">
            Cheque {{ record.chequeNo || '—' }} · {{ formatDate(record.chequeDate) }} · {{ formatCents(record.chequeAmount) }}
          </div>
          <div v-if="record.remark" class="mt-1 line-clamp-2 text-xs text-zinc-500 dark:text-zinc-400">
            {{ record.remark }}
          </div>
        </div>
        <IconChevron class="size-4 shrink-0 text-zinc-300 dark:text-zinc-600" />
      </button>
    </li>
  </ul>
</template>
