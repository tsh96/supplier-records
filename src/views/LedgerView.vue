<script setup lang="ts">
import type { LedgerRecord, LedgerScope, RecordFields } from '../../shared/types.ts'
import type { Ledger } from '~/lib/store.ts'
import { useLocalStorage, useMediaQuery } from '@vueuse/core'
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import IconChevronLeft from '~icons/lucide/chevron-left'
import IconChevronRight from '~icons/lucide/chevron-right'
import IconFilter from '~icons/lucide/list-filter'
import IconMerge from '~icons/lucide/merge'
import IconPencil from '~icons/lucide/pencil'
import IconPlus from '~icons/lucide/plus'
import IconReceipt from '~icons/lucide/receipt'
import IconSearch from '~icons/lucide/search'
import IconTrash from '~icons/lucide/trash'
import IconX from '~icons/lucide/x'
import AccountCombobox from '~/components/AccountCombobox.vue'
import AccountDialog from '~/components/AccountDialog.vue'
import AppSpinner from '~/components/AppSpinner.vue'
import DateInput from '~/components/DateInput.vue'
import EmptyState from '~/components/EmptyState.vue'
import LedgerList from '~/components/LedgerList.vue'
import LedgerTable from '~/components/LedgerTable.vue'
import MergeDialog from '~/components/MergeDialog.vue'
import PageHeader from '~/components/PageHeader.vue'
import RecordDialog from '~/components/RecordDialog.vue'
import SegmentedControl from '~/components/SegmentedControl.vue'
import SkeletonRows from '~/components/SkeletonRows.vue'
import StatTile from '~/components/StatTile.vue'
import { accountPath, bookPath, capitalize, useBook } from '~/lib/books.ts'
import { confirm } from '~/lib/confirm.ts'
import { formatCents, plural } from '~/lib/format.ts'
import { useProgressive } from '~/lib/progressive.ts'
import { accountById, addRecord, deleteAccount, deleteRecord, mergeAccounts, mergeTarget, openLedger, restoreRecord, scopeKey, updateRecord } from '~/lib/store.ts'
import { toast } from '~/lib/toast.ts'
import { rememberAccount, ui } from '~/lib/ui.ts'
import { yearOf } from '../../shared/dates.ts'
import { isPaid, isPending } from '../../shared/types.ts'

const props = defineProps<{ id: string }>()
const route = useRoute()
const router = useRouter()
// The table needs about 60rem. Below 1280px the sidebar no longer sits beside
// the page (see ~/lib/ui.ts), so from 1024px the table has that room.
const wide = useMediaQuery('(min-width: 1024px)')

const { book, info } = useBook()
const account = computed(() => accountById.value.get(props.id))

// An address with another book's name in it, from an old link: go to the right one.
watch(account, (found) => {
  if (found && found.book !== book) {
    void router.replace({
      path: accountPath(found),
      query: route.query,
    })
  }
}, { immediate: true })

// Switching to another account of the book, from a search in the header.

watch(() => props.id, rememberAccount, { immediate: true })
/** The accounts of this book opened lately, offered before anything is typed. */
const recent = computed(() => ui.recentAccounts
  .map(id => accountById.value.get(id))
  .filter((other): other is NonNullable<typeof other> => !!other && other.book === book && other.id !== props.id)
  .slice(0, 6))

function switchTo(other: { id: string, book: typeof book }): void {
  void router.push(accountPath(other))
}

// Filters

const currentYear = new Date().getFullYear()
/** 'all' or a four-digit year, shared by every account. */
const year = useLocalStorage('account-records:ledger-year', String(currentYear))
const status = ref<'all' | 'unpaid' | 'paid'>('all')
const query = ref('')
const showRange = ref(false)
const range = reactive({ field: 'invoice' as 'invoice' | 'cheque', from: null as string | null, to: null as string | null })
const rangeActive = computed(() => !!(range.from || range.to))

watch(() => route.query.year, (value) => {
  if (typeof value === 'string' && /^\d{4}$/.test(value))
    year.value = value
}, { immediate: true })

// Records load for the scope on screen: one year, all years, or a date range.

const scope = computed<LedgerScope>(() => {
  if (rangeActive.value) {
    return {
      kind: 'range',
      field: range.field,
      from: range.from,
      to: range.to,
    }
  }
  return year.value === 'all'
    ? { kind: 'all' }
    : {
        kind: 'year',
        year: Number(year.value),
      }
})

const ledger = shallowRef<Ledger | null>(null)
watch([
  () => props.id,
  () => scopeKey(props.id, scope.value),
], () => {
  ledger.value = openLedger(props.id, scope.value)
}, { immediate: true })
// Changed on another device, or a save failed: load it again.
watch(() => ledger.value?.stale, (stale) => {
  if (stale)
    ledger.value = openLedger(props.id, scope.value)
})

const allRecords = computed(() => ledger.value?.records ?? [])
const loading = computed(() => !!ledger.value?.loading && !ledger.value.complete)
/** Nothing has arrived yet for an account that has records. */
const firstLoad = computed(() => loading.value && allRecords.value.length === 0 && (account.value?.recordCount ?? 0) > 0)
/** Changed elsewhere: the records on screen are being read again. */
const reloading = computed(() => !!ledger.value?.loading && !!ledger.value.complete)

/** The years last loaded for this account, kept while another scope loads. */
const knownYears = ref<{ id: string, years: number[] }>({ id: '', years: [] })
watch(() => ledger.value?.years, (list) => {
  if (list?.length && ledger.value)
    knownYears.value = { id: ledger.value.accountId, years: list }
}, { immediate: true })

const years = computed(() => {
  const found = new Set<number>([currentYear])
  if (knownYears.value.id === props.id)
    knownYears.value.years.forEach(y => found.add(y))
  if (year.value !== 'all')
    found.add(Number(year.value))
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

// Long ledgers render in steps, newest records first: the table shows the
// last rows and reveals earlier ones on request; the list grows as it scrolls.

const filterKey = computed(() => `${scopeKey(props.id, scope.value)}|${status.value}|${query.value}`)
const tableWindow = useProgressive({ step: 300, reset: filterKey })
const listWindow = useProgressive({ step: 100, reset: filterKey })
const listSentinel = listWindow.sentinel

const tableRows = computed(() => rows.value.slice(Math.max(0, rows.value.length - tableWindow.limit.value)))
const hiddenEarlier = computed(() => rows.value.length - tableRows.value.length)

/** Newest first on small screens, where the latest records matter most. */
const listRows = computed(() => rows.value.slice(-listWindow.limit.value).reverse())
const listHasMore = computed(() => listRows.value.length < rows.value.length)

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

// Account actions

const renameOpen = ref(false)
const mergeOpen = ref(false)

async function merge(otherId: string, name: string): Promise<void> {
  const shownId = props.id
  // Decided once: the record counts may change while the page moves.
  const kept = mergeTarget(shownId, otherId)
  if (!kept)
    return
  const goneId = kept.id === shownId
    ? otherId
    : shownId
  // To the account that stays first, so this page never shows one that is gone.
  if (kept.id !== shownId)
    await router.push(accountPath(kept))
  if (!mergeAccounts(goneId, kept.id, name))
    return
  ledger.value = openLedger(kept.id, scope.value)
  toast(`Merged into ${name}`)
}

async function removeAccount(): Promise<void> {
  const target = account.value
  if (!target)
    return
  const count = target.recordCount
  const ok = await confirm({
    title: `Delete ${target.name}?`,
    message: count
      ? `This also deletes its ${plural(count, 'record')}. This cannot be undone here; download a backup first if you may need them.`
      : `This ${info.one} has no records.`,
    confirmLabel: `Delete ${info.one}`,
    danger: true,
  })
  if (!ok)
    return
  deleteAccount(target.id)
  toast(`Deleted ${target.name}`)
  await router.push(bookPath(book))
}

const statusOptions = [
  { value: 'all', label: 'All' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'paid', label: 'Paid' },
] as const
</script>

<template>
  <div v-if="account" class="mx-auto max-w-[1600px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader :title="account.name" :eyebrow="info.title" :subtitle="`${plural(account.recordCount, 'record')} in total`">
      <template #actions>
        <AccountCombobox
          class="mr-1 w-60 max-md:hidden"
          :book="book"
          :exclude="[account.id]"
          :placeholder="`Switch ${info.one}`"
          :label="`Open another ${info.one}`"
          :suggestions="recent"
          suggestions-label="Recently opened"
          shortcut
          @pick="switchTo"
        />
        <button type="button" class="btn btn-ghost max-sm:w-9 max-sm:px-0" :aria-label="`Rename ${info.one}`" title="Rename" @click="renameOpen = true">
          <IconPencil class="size-4" /> <span class="max-sm:hidden">Rename</span>
        </button>
        <button type="button" class="btn btn-ghost max-sm:w-9 max-sm:px-0" :aria-label="`Merge with another ${info.one}`" title="Merge with another" @click="mergeOpen = true">
          <IconMerge class="size-4" /> <span class="max-sm:hidden">Merge</span>
        </button>
        <button type="button" class="btn btn-ghost max-sm:w-9 max-sm:px-0 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10 dark:hover:text-red-400" :aria-label="`Delete ${info.one}`" title="Delete" @click="removeAccount">
          <IconTrash class="size-4" /> <span class="max-sm:hidden">Delete</span>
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
      <StatTile label="Invoiced" :value="formatCents(totals.invoiced)" :hint="scopeLabel" :loading="firstLoad" :updating="loading || reloading" />
      <StatTile label="Paid" :value="formatCents(totals.paid)" :hint="scopeLabel" :loading="firstLoad" :updating="loading || reloading" />
      <StatTile label="Unpaid invoices" :value="formatCents(totals.unpaidAmount)" :hint="plural(totals.unpaidCount, 'invoice')" :loading="firstLoad" :updating="loading || reloading" />
      <StatTile label="Shown" :value="rows.length.toLocaleString('en-US')" :hint="`of ${plural(account.recordCount, 'record')}`" :loading="firstLoad" :updating="loading || reloading" />
    </div>

    <!-- Records -->
    <div class="mt-4">
      <p v-if="ledger?.error" class="card mb-3 flex items-center justify-between gap-3 px-4 py-3 text-sm text-red-700 dark:text-red-400" role="alert">
        <span>Could not load records: {{ ledger.error }}</span>
        <button type="button" class="btn btn-sm btn-secondary" @click="ledger = openLedger(props.id, scope)">
          Try again
        </button>
      </p>
      <p v-if="(loading && !firstLoad) || reloading" class="mb-3 flex animate-appear items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400" role="status">
        <AppSpinner class="size-4" />
        <template v-if="reloading">
          Updating…
        </template>
        <template v-else-if="allRecords.length">
          Loaded {{ allRecords.length.toLocaleString() }} records…
        </template>
        <template v-else>
          Loading records…
        </template>
      </p>
      <template v-if="wide">
        <button v-if="hiddenEarlier > 0" type="button" class="btn btn-secondary mb-2 w-full" @click="tableWindow.more()">
          Show earlier records ({{ hiddenEarlier.toLocaleString() }} more)
        </button>
        <LedgerTable
          :rows="tableRows"
          :totals="totals"
          :loading="firstLoad"
          @update="onUpdate"
          @delete="removeRecord"
          @add="addRow"
          @focus-row="onFocusRow"
          @blur-row="onBlurRow"
        />
      </template>
      <template v-else>
        <template v-if="listRows.length">
          <LedgerList :rows="listRows" @open="openRecord" />
          <div v-if="listHasMore" :ref="listSentinel" class="py-4 text-center text-xs text-zinc-500">
            Loading more…
          </div>
        </template>
        <div v-else-if="firstLoad" class="card overflow-clip">
          <SkeletonRows :rows="6" label="Loading records…" />
        </div>
        <div v-else-if="!loading" class="card">
          <EmptyState :title="account.recordCount ? 'No records match these filters' : 'No records yet'" :description="`Add the first invoice for this ${info.one}.`">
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
    <AccountDialog v-model:open="renameOpen" :book="book" :account="account" />
    <MergeDialog v-model:open="mergeOpen" :account="account" @merge="merge" />
  </div>

  <div v-else class="mx-auto max-w-3xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader :title="`${capitalize(info.one)} not found`" :eyebrow="info.title" />
    <div class="card mt-5">
      <EmptyState :title="`This ${info.one} does not exist`" description="It may have been deleted on another device.">
        <RouterLink :to="bookPath(book)" class="btn btn-secondary">
          Back to {{ info.title.toLowerCase() }}
        </RouterLink>
      </EmptyState>
    </div>
  </div>
</template>
