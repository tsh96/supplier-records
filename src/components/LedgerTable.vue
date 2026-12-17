<script setup lang="ts">
import type { LedgerRecord, RecordFields } from '../../shared/types.ts'
import IconPlus from '~icons/lucide/plus'
import IconTrash from '~icons/lucide/trash'
import { formatCents } from '~/lib/format.ts'
import { isPaid, isPending } from '../../shared/types.ts'
import DateInput from './DateInput.vue'
import MoneyInput from './MoneyInput.vue'

defineProps<{
  rows: LedgerRecord[]
  totals: { invoiced: number, paid: number }
  /** The first records are on their way: placeholder rows stand in for them. */
  loading?: boolean
}>()

const emit = defineEmits<{
  update: [id: string, changes: Partial<RecordFields>]
  delete: [id: string]
  /** Add a row; `column` is the cell to focus in it. */
  add: [column?: string]
  focusRow: [id: string]
  blurRow: [id: string]
}>()

const skeleton = [62, 45, 70, 52, 38, 58]

function onFocusOut(event: FocusEvent, id: string): void {
  const row = event.currentTarget as HTMLElement
  if (!row.contains(event.relatedTarget as Node | null))
    emit('blurRow', id)
}

/** Enter moves down a row in the same column, Shift+Enter up; past the last row it adds one. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.isComposing || event.altKey || event.metaKey || event.ctrlKey)
    return
  const cell = event.target as HTMLElement
  const column = cell.dataset.col
  if (!column)
    return
  event.preventDefault()
  cell.blur()
  const row = cell.closest('tr')
  const next = (event.shiftKey ? row?.previousElementSibling : row?.nextElementSibling) as HTMLElement | null
  if (next)
    next.querySelector<HTMLElement>(`[data-col="${column}"]`)?.focus()
  else if (!event.shiftKey)
    emit('add', column)
}

/** The status dot of each row, named in a legend above the table. */
const STATUS = {
  paid: { label: 'Paid', dot: 'bg-emerald-500' },
  unpaid: { label: 'Unpaid', dot: 'bg-amber-400' },
  empty: { label: 'Empty', dot: 'bg-zinc-300 dark:bg-zinc-600' },
}

function status(record: LedgerRecord): (typeof STATUS)[keyof typeof STATUS] {
  if (isPaid(record))
    return STATUS.paid
  if (isPending(record))
    return STATUS.unpaid
  return STATUS.empty
}
</script>

<template>
  <ul v-if="rows.length || loading" class="mb-2 flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400" aria-label="Row status">
    <li v-for="item in STATUS" :key="item.label" class="inline-flex items-center gap-1.5">
      <span class="size-1.5 rounded-full" :class="item.dot" />
      {{ item.label }}
    </li>
  </ul>
  <div class="card overflow-clip">
    <table class="w-full table-fixed border-separate border-spacing-0 text-sm">
      <colgroup>
        <col class="w-12">
        <col class="w-[8.25rem]">
        <col class="w-28">
        <col class="w-[7.5rem]">
        <col class="w-[8.25rem]">
        <col class="w-28">
        <col class="w-[7.5rem]">
        <col>
        <col class="w-10">
      </colgroup>
      <thead class="sticky top-0 z-10 bg-white/95 backdrop-blur dark:bg-zinc-900/95">
        <tr class="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
          <th rowspan="2" class="border-b border-zinc-200 dark:border-zinc-800" />
          <th colspan="3" class="px-3 pt-3 pb-1 text-left">
            Invoice
          </th>
          <th colspan="3" class="border-l border-zinc-100 px-3 pt-3 pb-1 text-left dark:border-zinc-800">
            Payment
          </th>
          <th rowspan="2" class="border-b border-l border-zinc-200 border-l-zinc-100 px-3 text-left align-bottom dark:border-zinc-800 dark:border-l-zinc-800">
            <span class="mb-2 block">Remark</span>
          </th>
          <th rowspan="2" class="border-b border-zinc-200 dark:border-zinc-800" />
        </tr>
        <tr class="text-xs text-zinc-500 dark:text-zinc-400 [&>th]:border-b [&>th]:border-zinc-200 [&>th]:px-3 [&>th]:pb-2 [&>th]:font-medium dark:[&>th]:border-zinc-800">
          <th class="text-left">
            Date
          </th>
          <th class="text-left">
            Invoice no.
          </th>
          <th class="text-right">
            Amount
          </th>
          <th class="border-l border-l-zinc-100 text-left dark:border-l-zinc-800">
            Date
          </th>
          <th class="text-left">
            Cheque no.
          </th>
          <th class="text-right">
            Amount
          </th>
        </tr>
      </thead>
      <TransitionGroup tag="tbody" move-class="transition-transform duration-300" @keydown="onKeydown">
        <tr
          v-for="(record, index) in rows"
          :key="record.id"
          :data-row-id="record.id"
          class="bg-white transition-colors focus-within:bg-indigo-50/40 hover:bg-zinc-50/80 dark:bg-zinc-900 dark:focus-within:bg-indigo-500/5 dark:hover:bg-zinc-800/40 [&>td]:border-b [&>td]:border-zinc-100 [&>td]:px-1 [&>td]:py-1 dark:[&>td]:border-zinc-800/70"
          @focusin="emit('focusRow', record.id)"
          @focusout="onFocusOut($event, record.id)"
        >
          <td class="pl-3!">
            <div class="flex items-center gap-2">
              <span class="size-1.5 shrink-0 rounded-full" :class="status(record).dot" role="img" :aria-label="status(record).label" />
              <span class="text-xs text-zinc-400 tabular">{{ index + 1 }}</span>
            </div>
          </td>
          <td>
            <DateInput
              :model-value="record.invoiceDate"
              variant="cell"
              data-col="invoiceDate"
              aria-label="Invoice date"
              @update:model-value="emit('update', record.id, { invoiceDate: $event })"
            />
          </td>
          <td>
            <input
              :value="record.invoiceNo"
              class="cell"
              data-col="invoiceNo"
              aria-label="Invoice number"
              autocomplete="off"
              maxlength="200"
              @input="emit('update', record.id, { invoiceNo: ($event.target as HTMLInputElement).value })"
            >
          </td>
          <td>
            <MoneyInput
              :model-value="record.invoiceAmount"
              variant="cell"
              data-col="invoiceAmount"
              aria-label="Invoice amount"
              @update:model-value="emit('update', record.id, { invoiceAmount: $event })"
            />
          </td>
          <td class="border-l border-l-zinc-100 dark:border-l-zinc-800/70">
            <DateInput
              :model-value="record.chequeDate"
              variant="cell"
              data-col="chequeDate"
              aria-label="Cheque date"
              @update:model-value="emit('update', record.id, { chequeDate: $event })"
            />
          </td>
          <td>
            <input
              :value="record.chequeNo"
              class="cell"
              data-col="chequeNo"
              aria-label="Cheque number"
              autocomplete="off"
              maxlength="200"
              @input="emit('update', record.id, { chequeNo: ($event.target as HTMLInputElement).value })"
            >
          </td>
          <td>
            <MoneyInput
              :model-value="record.chequeAmount"
              variant="cell"
              data-col="chequeAmount"
              aria-label="Cheque amount"
              @update:model-value="emit('update', record.id, { chequeAmount: $event })"
            />
          </td>
          <td class="border-l border-l-zinc-100 dark:border-l-zinc-800/70">
            <input
              :value="record.remark"
              :title="record.remark || undefined"
              class="cell"
              data-col="remark"
              aria-label="Remark"
              autocomplete="off"
              maxlength="4000"
              @input="emit('update', record.id, { remark: ($event.target as HTMLInputElement).value })"
            >
          </td>
          <td class="text-center">
            <button
              type="button"
              class="btn btn-sm btn-icon btn-ghost text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:text-zinc-500 dark:hover:bg-red-500/10 dark:hover:text-red-400"
              aria-label="Delete record"
              title="Delete record"
              @click="emit('delete', record.id)"
            >
              <IconTrash class="size-4" />
            </button>
          </td>
        </tr>
      </TransitionGroup>
      <tbody v-if="loading && !rows.length" class="animate-appear" role="status">
        <tr class="sr-only">
          <td colspan="9">
            Loading records…
          </td>
        </tr>
        <tr v-for="(width, i) in skeleton" :key="i" aria-hidden="true" class="[&>td]:border-b [&>td]:border-zinc-100 [&>td]:px-3 [&>td]:py-3.5 dark:[&>td]:border-zinc-800/70">
          <td class="pl-4!">
            <span class="block size-1.5 rounded-full bg-zinc-200 dark:bg-zinc-700" />
          </td>
          <td><span class="block h-3 w-20 animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-700/60" /></td>
          <td><span class="block h-3 animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-700/60" :style="{ width: `${width}%` }" /></td>
          <td><span class="ml-auto block h-3 w-16 animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-700/60" /></td>
          <td><span class="block h-3 w-20 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" /></td>
          <td><span class="block h-3 w-3/5 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" /></td>
          <td><span class="ml-auto block h-3 w-16 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" /></td>
          <td><span class="block h-3 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" :style="{ width: `${width - 20}%` }" /></td>
          <td />
        </tr>
      </tbody>
      <tfoot v-if="rows.length">
        <tr class="text-sm font-semibold tabular [&>td]:bg-zinc-50/80 [&>td]:px-3 [&>td]:py-2.5 dark:[&>td]:bg-zinc-800/30">
          <td colspan="3" class="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Total · {{ rows.length }} {{ rows.length === 1 ? 'record' : 'records' }}
          </td>
          <td class="text-right">
            {{ formatCents(totals.invoiced) }}
          </td>
          <td colspan="2" class="border-l border-l-zinc-100 dark:border-l-zinc-800" />
          <td class="text-right">
            {{ formatCents(totals.paid) }}
          </td>
          <td colspan="2" class="border-l border-l-zinc-100 dark:border-l-zinc-800" />
        </tr>
      </tfoot>
    </table>
    <button
      type="button"
      class="flex w-full cursor-pointer items-center gap-2 border-t border-zinc-100 px-4 py-2.5 text-sm font-medium text-zinc-500 transition-colors hover:bg-zinc-50 hover:text-zinc-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100"
      @click="emit('add')"
    >
      <IconPlus class="size-4" /> Add record
      <span class="ml-auto text-xs font-normal text-zinc-400">Enter on the last row adds another</span>
    </button>
  </div>
</template>
