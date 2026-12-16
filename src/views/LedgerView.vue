<script setup lang="ts">
import type { LedgerRecord, RecordFields } from '../../shared/types.ts'
import { useLocalStorage, useMediaQuery } from '@vueuse/core'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import IconChevronLeft from '~icons/lucide/chevron-left'
import IconChevronRight from '~icons/lucide/chevron-right'
import IconFilter from '~icons/lucide/list-filter'
import IconPencil from '~icons/lucide/pencil'
import IconPlus from '~icons/lucide/plus'
import IconReceipt from '~icons/lucide/receipt'
import IconSearch from '~icons/lucide/search'
import IconTrash from '~icons/lucide/trash'
import IconX from '~icons/lucide/x'
import DateInput from '~/components/DateInput.vue'
import EmptyState from '~/components/EmptyState.vue'
import LedgerList from '~/components/LedgerList.vue'
import LedgerTable from '~/components/LedgerTable.vue'
import PageHeader from '~/components/PageHeader.vue'
import RecordDialog from '~/components/RecordDialog.vue'
import SegmentedControl from '~/components/SegmentedControl.vue'
import StatTile from '~/components/StatTile.vue'
import SupplierDialog from '~/components/SupplierDialog.vue'
import { confirm } from '~/lib/confirm.ts'
import { formatCents, plural } from '~/lib/format.ts'
import { addRecord, deleteRecord, deleteSupplier, recordsBySupplier, restoreRecord, supplierById, updateRecord } from '~/lib/store.ts'
import { toast } from '~/lib/toast.ts'
import { yearOf } from '../../shared/dates.ts'
import { isPaid, isPending } from '../../shared/types.ts'

const props = defineProps<{ id: string }>()
const route = useRoute()
const router = useRouter()
const wide = useMediaQuery('(min-width: 1280px)')

const supplier = computed(() => supplierById.value.get(props.id))
const allRecords = computed(() => recordsBySupplier.value.get(props.id) ?? [])

// Filters

const currentYear = new Date().getFullYear()
/** 'all' or a four-digit year, shared by every supplier. */
const year = useLocalStorage('supplier-records:ledger-year', String(currentYear))
const status = ref<'all' | 'unpaid' | 'paid'>('all')
const query = ref('')
const showRange = ref(false)
const range = reactive({ field: 'invoice' as 'invoice' | 'cheque', from: null as string | null, to: null as string | null })
const rangeActive = computed(() => !!(range.from || range.to))

watch(() => route.query.year, (value) => {
  if (typeof value === 'string' && /^\d{4}$/.test(value))
    year.value = value
}, { immediate: true })

const years = computed(() => {
  const found = new Set<number>([currentYear])
  for (const record of allRecords.value) {
    if (record.invoiceDate)
      found.add(yearOf(record.invoiceDate))
  }
  return [...found].sort((a, b) => b - a)
})

function stepYear(direction: -1 | 1): void {
  const list = years.value
  if (year.value === 'all')
    return
  const index = list.indexOf(Number(year.value))
  const next = list[index - direction]
  if (next !== undefined)
    year.value = String(next)
}

/** Records touched in this view stay visible even if an edit moves them out of the filter. */
const pinned = reactive(new Set<string>())
watch([
  () => props.id,
  year,
  status,
  query,
  () => ({ ...range }),
], () => pinned.clear())

function matches(record: LedgerRecord, q: string): boolean {
  if (rangeActive.value) {
    const date = range.field === 'invoice'
      ? record.invoiceDate
      : record.chequeDate
    if (!date || (range.from && date < range.from) || (range.to && date > range.to))
      return false
  }
  // Like the old app, records without an invoice date show in every year.
  else if (year.value !== 'all' && record.invoiceDate && !record.invoiceDate.startsWith(year.value)) {
    return false
  }
  if (status.value === 'unpaid' && isPaid(record))
    return false
  if (status.value === 'paid' && !isPaid(record))
    return false
  if (q && !`${record.invoiceNo}\n${record.chequeNo}\n${record.remark}`.toLowerCase().includes(q))
    return false
  return true
}

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return allRecords.value.filter(record => pinned.has(record.id) || matches(record, q))
})

// Ordering: by invoice date, undated last. A row being edited keeps its place
// until focus leaves it, so it does not jump while a date is typed.

const editing = reactive({ id: null as string | null, key: '' })
watch(() => props.id, () => {
  query.value = ''
  editing.id = null
})

function sortKey(record: LedgerRecord): string {
  return `${record.invoiceDate ?? '9999-99-99'}|${String(record.createdAt).padStart(16, '0')}`
}

const rows = computed(() => filtered.value
  .map(record => ({
    record,
    key: editing.id === record.id
      ? editing.key
      : sortKey(record),
  }))
  .sort((a, b) => (a.key < b.key
    ? -1
    : a.key > b.key
      ? 1
      : 0))
  .map(entry => entry.record))

/** Newest first on small screens, where the latest records matter most. */
const listRows = computed(() => [...rows.value].reverse())

function onFocusRow(id: string): void {
  pinned.add(id)
  if (editing.id === id)
    return
  const record = allRecords.value.find(r => r.id === id)
  editing.id = id
  editing.key = record
    ? sortKey(record)
    : ''
}

function onBlurRow(id: string): void {
  if (editing.id === id)
    editing.id = null
}

const totals = computed(() => {
  let invoiced = 0
  let paid = 0
  let unpaidCount = 0
  let unpaidAmount = 0
  for (const record of rows.value) {
    invoiced += record.invoiceAmount
    paid += record.chequeAmount
    if (isPending(record)) {
      unpaidCount++
      unpaidAmount += record.invoiceAmount
    }
  }
  return {
    invoiced,
    paid,
    unpaidCount,
    unpaidAmount,
  }
})

const scopeLabel = computed(() => {
  if (rangeActive.value) {
    return `${range.field === 'invoice'
      ? 'Invoice'
      : 'Cheque'} dates ${range.from ?? '…'} – ${range.to ?? '…'}`
  }
  return year.value === 'all'
    ? 'All years'
    : year.value
})

// Editing

function onUpdate(id: string, changes: Partial<RecordFields>): void {
  updateRecord(id, changes)
}

async function addRow(column = 'invoiceDate'): Promise<void> {
  const record = addRecord(props.id)
  pinned.add(record.id)
  await nextTick()
  document.querySelector<HTMLElement>(`[data-row-id="${record.id}"] [data-col="${column}"]`)?.focus()
}

function removeRecord(id: string): void {
  const removed = deleteRecord(id)
  if (removed) {
    toast('Record deleted', {
      action: {
        label: 'Undo',
        run: () => restoreRecord(removed),
      },
    })
  }
}

// Small-screen editing goes through a dialog.
const dialogOpen = ref(false)
const dialogRecord = ref<LedgerRecord | null>(null)

function openRecord(id: string | null): void {
  dialogRecord.value = id
    ? allRecords.value.find(r => r.id === id) ?? null
    : null
  dialogOpen.value = true
}

function saveDialog(fields: RecordFields): void {
  if (dialogRecord.value) {
    updateRecord(dialogRecord.value.id, fields)
  }
  else {
    const record = addRecord(props.id, fields)
    pinned.add(record.id)
  }
}

// Supplier actions

const renameOpen = ref(false)

async function removeSupplier(): Promise<void> {
  const target = supplier.value
  if (!target)
    return
  const count = allRecords.value.length
  const ok = await confirm({
    title: `Delete ${target.name}?`,
    message: count
      ? `This also deletes its ${plural(count, 'record')}. This cannot be undone here; download a backup first if you may need them.`
      : 'This supplier has no records.',
    confirmLabel: 'Delete supplier',
    danger: true,
  })
  if (!ok)
    return
  deleteSupplier(target.id)
  toast(`Deleted ${target.name}`)
  await router.push('/')
}

const statusOptions = [
  { value: 'all', label: 'All' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'paid', label: 'Paid' },
] as const
</script>

<template>
  <div v-if="supplier" class="mx-auto max-w-[1600px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader :title="supplier.name" :subtitle="`${plural(allRecords.length, 'record')} in total`">
      <template #actions>
        <button type="button" class="btn btn-ghost btn-icon" title="Rename supplier" aria-label="Rename supplier" @click="renameOpen = true">
          <IconPencil class="size-4" />
        </button>
        <button type="button" class="btn btn-ghost btn-icon hover:text-red-600 dark:hover:text-red-400" title="Delete supplier" aria-label="Delete supplier" @click="removeSupplier">
          <IconTrash class="size-4" />
        </button>
        <button v-if="!wide" type="button" class="btn btn-primary ml-1" @click="openRecord(null)">
          <IconPlus class="size-4" /> Add
        </button>
      </template>
    </PageHeader>

    <!-- Filters -->
    <div class="mt-5 flex flex-wrap items-center gap-2">
      <div class="inline-flex h-9 items-center rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-700 dark:bg-zinc-900" :class="{ 'opacity-50': rangeActive }">
        <button type="button" class="btn btn-sm btn-icon btn-ghost" aria-label="Previous year" :disabled="rangeActive || year === 'all' || Number(year) <= years[years.length - 1]!" @click="stepYear(-1)">
          <IconChevronLeft class="size-4" />
        </button>
        <label class="sr-only" for="ledger-year">Year</label>
        <select id="ledger-year" v-model="year" :disabled="rangeActive" class="h-8 cursor-pointer appearance-none bg-transparent px-1 text-center text-sm font-medium tabular outline-none">
          <option value="all">
            All years
          </option>
          <option v-for="y in years" :key="y" :value="String(y)">
            {{ y }}
          </option>
        </select>
        <button type="button" class="btn btn-sm btn-icon btn-ghost" aria-label="Next year" :disabled="rangeActive || year === 'all' || Number(year) >= years[0]!" @click="stepYear(1)">
          <IconChevronRight class="size-4" />
        </button>
      </div>
      <SegmentedControl v-model="status" :options="statusOptions" label="Payment status" />
      <button
        type="button"
        class="btn btn-secondary"
        :class="{ 'ring-2 ring-indigo-500/30': rangeActive }"
        :aria-expanded="showRange"
        aria-controls="ledger-range"
        @click="showRange = !showRange"
      >
        <IconFilter class="size-4" /> Date range
        <span v-if="rangeActive" class="size-1.5 rounded-full bg-indigo-500" />
      </button>
      <label class="relative ml-auto block w-full sm:w-72">
        <span class="sr-only">Search records</span>
        <IconSearch class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
        <input v-model="query" type="search" class="input pl-9" placeholder="Search invoice, cheque or remark">
      </label>
    </div>

    <div v-if="showRange" id="ledger-range" class="card mt-2 flex flex-wrap items-end gap-3 p-3">
      <label class="block">
        <span class="label">Filter by</span>
        <select v-model="range.field" class="input mt-1 w-40">
          <option value="invoice">Invoice date</option>
          <option value="cheque">Cheque date</option>
        </select>
      </label>
      <label class="block">
        <span class="label">From</span>
        <DateInput v-model="range.from" class="mt-1 w-40" />
      </label>
      <label class="block">
        <span class="label">To</span>
        <DateInput v-model="range.to" class="mt-1 w-40" />
      </label>
      <button v-if="rangeActive" type="button" class="btn btn-ghost" @click="range.from = null; range.to = null">
        <IconX class="size-4" /> Clear
      </button>
      <p class="basis-full text-xs text-zinc-500 dark:text-zinc-400">
        While a range is set it replaces the year filter.
      </p>
    </div>

    <!-- Summary -->
    <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile label="Invoiced" :value="formatCents(totals.invoiced)" :hint="scopeLabel" />
      <StatTile label="Paid" :value="formatCents(totals.paid)" :hint="scopeLabel" />
      <StatTile label="Unpaid invoices" :value="formatCents(totals.unpaidAmount)" :hint="plural(totals.unpaidCount, 'invoice')" />
      <StatTile label="Shown" :value="String(rows.length)" :hint="`of ${plural(allRecords.length, 'record')}`" />
    </div>

    <!-- Records -->
    <div class="mt-4">
      <template v-if="wide">
        <LedgerTable
          :rows="rows"
          :totals="totals"
          @update="onUpdate"
          @delete="removeRecord"
          @add="addRow"
          @focus-row="onFocusRow"
          @blur-row="onBlurRow"
        />
      </template>
      <template v-else>
        <LedgerList v-if="listRows.length" :rows="listRows" @open="openRecord" />
        <div v-else class="card">
          <EmptyState :title="allRecords.length ? 'No records match these filters' : 'No records yet'" description="Add the first invoice for this supplier.">
            <template #icon>
              <IconReceipt class="size-5" />
            </template>
            <button type="button" class="btn btn-primary" @click="openRecord(null)">
              <IconPlus class="size-4" /> Add record
            </button>
          </EmptyState>
        </div>
      </template>
    </div>

    <RecordDialog v-model:open="dialogOpen" :record="dialogRecord" @save="saveDialog" @delete="removeRecord" />
    <SupplierDialog v-model:open="renameOpen" :supplier="supplier" />
  </div>

  <div v-else class="mx-auto max-w-3xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Supplier not found" />
    <div class="card mt-5">
      <EmptyState title="This supplier does not exist" description="It may have been deleted on another device.">
        <RouterLink to="/" class="btn btn-secondary">
          Back to overview
        </RouterLink>
      </EmptyState>
    </div>
  </div>
</template>
