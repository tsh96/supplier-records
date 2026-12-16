<script setup lang="ts">
import type { AccountSummary, LedgerRecord } from '../../shared/types.ts'
import type { PendingSearch } from '~/lib/queries.ts'
import { refDebounced } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import IconCheck from '~icons/lucide/circle-check'
import IconSearch from '~icons/lucide/search'
import AppSpinner from '~/components/AppSpinner.vue'
import EmptyState from '~/components/EmptyState.vue'
import LoadingState from '~/components/LoadingState.vue'
import PageHeader from '~/components/PageHeader.vue'
import SkeletonRows from '~/components/SkeletonRows.vue'
import StatTile from '~/components/StatTile.vue'
import { accountPath, useBook } from '~/lib/books.ts'
import { formatCents, formatDate, plural } from '~/lib/format.ts'
import { useProgressive } from '~/lib/progressive.ts'
import { loadPending, PENDING_PER_ACCOUNT, pendingOf, searchPending, sortPending } from '~/lib/queries.ts'
import { accountById, accountsByName, sync, totals } from '~/lib/store.ts'
import { daysBetween, today } from '../../shared/dates.ts'

interface Group {
  account: AccountSummary
  /** Undefined while loading. */
  records: LedgerRecord[] | undefined
  count: number
  amount: number
}

const { book, info } = useBook()
const bookTotals = computed(() => totals.value[book])
/** Money owed to suppliers, or by customers. */
const owedLabel = book === 'supplier'
  ? 'Suppliers owed'
  : 'Customers owing'

const query = ref('')
const search = refDebounced(computed(() => query.value.trim()), 300)
const todayDate = today()

// Without a search: every account with unpaid invoices, by name, with its
// pending invoices loaded as its group scrolls into view.

const owed = computed(() => accountsByName.value[book].filter(a => a.pendingCount > 0))
const { limit, sentinel } = useProgressive({ step: 25 })
const shownAccounts = computed(() => owed.value.slice(0, limit.value))

/** Loading the invoices of the accounts on screen failed; they offer a retry. */
const loadFailed = ref(false)

function loadShown(): void {
  loadFailed.value = false
  loadPending(shownAccounts.value).catch(() => {
    loadFailed.value = true
  })
}

watch([shownAccounts, search], ([, q]) => {
  if (!q)
    loadShown()
}, { immediate: true })

// With a search: the server finds matching invoices across the book's accounts.

const results = ref<PendingSearch & { query: string } | null>(null)
const searching = ref(false)
/** The search that failed, with why. */
const searchError = ref<{ query: string, message: string } | null>(null)
const searchFailed = computed(() => !!search.value && searchError.value?.query === search.value)
/** From the first keystroke until the results for what was typed are in. */
const searchBusy = computed(() => {
  const typed = query.value.trim()
  if (!typed || (typed === search.value && searchFailed.value))
    return false
  return typed !== search.value || searching.value || results.value?.query !== typed
})
/** The results on screen are for an earlier search, while the next one runs. */
const staleResults = computed(() => !!search.value && !!results.value && results.value.query !== search.value)

async function runSearch(q: string): Promise<void> {
  searchError.value = null
  if (!q) {
    results.value = null
    return
  }
  searching.value = true
  try {
    const found = await searchPending(book, q)
    if (search.value === q)
      results.value = { ...found, query: q }
  }
  catch (error) {
    if (search.value === q) {
      // Earlier results would read as the answer to this search.
      results.value = null
      searchError.value = { query: q, message: (error as Error).message }
    }
  }
  finally {
    if (search.value === q)
      searching.value = false
  }
}
watch(search, runSearch)

const groups = computed<Group[]>(() => {
  if (!search.value) {
    return shownAccounts.value.map(account => ({
      account,
      records: pendingOf(account),
      count: account.pendingCount,
      amount: account.pendingAmount,
    }))
  }
  const found = results.value
  if (!found)
    return []
  const byAccount = new Map<string, LedgerRecord[]>()
  for (const record of found.records) {
    let list = byAccount.get(record.accountId)
    if (!list)
      byAccount.set(record.accountId, list = [])
    list.push(record)
  }
  const list: Group[] = []
  for (const [id, records] of byAccount) {
    const account = accountById.value.get(id)
    if (account) {
      list.push({
        account,
        records: sortPending(records),
        count: records.length,
        amount: records.reduce((sum, r) => sum + r.invoiceAmount, 0),
      })
    }
  }
  const rank = new Map(accountsByName.value[book].map((a, i) => [a.id, i]))
  return list.sort((a, b) => rank.get(a.account.id)! - rank.get(b.account.id)!)
})

/** A search's totals are not known until its results are in. */
const tilesLoading = computed(() => !!search.value && !results.value && !searchFailed.value)
/** Without a search the totals come from the server, so they catch up once local changes are saved. */
const tilesUpdating = computed(() => query.value.trim()
  ? searchBusy.value
  : sync.pending > 0)

const hasMore = computed(() => !search.value && shownAccounts.value.length < owed.value.length)

const unpaid = computed(() => search.value
  ? {
      amount: groups.value.reduce((sum, g) => sum + g.amount, 0),
      count: groups.value.reduce((sum, g) => sum + g.count, 0),
    }
  : { amount: bookTotals.value.pendingAmount, count: bookTotals.value.pendingCount })

const oldest = computed(() => {
  if (!search.value)
    return bookTotals.value.oldestPending
  let date: string | null = null
  for (const group of groups.value) {
    for (const record of group.records ?? []) {
      if (record.invoiceDate && (!date || record.invoiceDate < date))
        date = record.invoiceDate
    }
  }
  return date
})

function age(record: LedgerRecord): string {
  if (!record.invoiceDate)
    return ''
  const days = daysBetween(record.invoiceDate, todayDate)
  return days <= 0
    ? 'Today'
    : `${days} d`
}

function ageClass(record: LedgerRecord): string {
  if (!record.invoiceDate)
    return 'text-zinc-400'
  const days = daysBetween(record.invoiceDate, todayDate)
  if (days > 90)
    return 'text-red-600 dark:text-red-400 font-medium'
  if (days > 30)
    return 'text-amber-700 dark:text-amber-400'
  return 'text-zinc-500 dark:text-zinc-400'
}

function ledgerLink(group: Group, record?: LedgerRecord): string {
  return accountPath(group.account, record?.invoiceDate?.slice(0, 4))
}
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Pending invoices" subtitle="Invoices without a cheque date, across all years" :eyebrow="info.title" />

    <div class="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
      <StatTile label="Unpaid amount" :value="searchFailed ? '—' : formatCents(unpaid.amount)" :hint="searchFailed ? '' : plural(unpaid.count, 'invoice')" :loading="tilesLoading" :updating="tilesUpdating" />
      <StatTile :label="owedLabel" :value="searchFailed ? '—' : (search ? groups.length : bookTotals.owed).toLocaleString()" :hint="search ? 'matching the search' : 'with unpaid invoices'" :loading="tilesLoading" :updating="tilesUpdating" />
      <StatTile class="max-lg:col-span-2" label="Oldest unpaid" :value="oldest ? formatDate(oldest) : '—'" :hint="oldest ? `${daysBetween(oldest, todayDate)} days ago` : ''" :loading="tilesLoading" :updating="tilesUpdating" />
    </div>

    <div v-if="bookTotals.pendingCount" class="mt-4 flex flex-wrap items-center gap-3">
      <label class="relative block w-full sm:w-80">
        <span class="sr-only">Search pending invoices</span>
        <IconSearch class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
        <input v-model="query" type="search" class="input pl-9" :placeholder="`Search ${info.one}, invoice or remark`">
      </label>
      <span v-if="searchBusy && groups.length" class="flex animate-appear items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400" role="status">
        <AppSpinner class="size-3.5" /> Searching…
      </span>
      <span v-else-if="search && results?.truncated" class="text-xs text-zinc-500 dark:text-zinc-400">
        Showing the first {{ results.records.length.toLocaleString() }} matches; narrow the search to see the rest.
      </span>
    </div>

    <div v-if="groups.length" class="mt-4 space-y-4 transition-opacity" :class="{ 'opacity-60': staleResults }" :aria-busy="staleResults || undefined">
      <section v-for="group in groups" :key="group.account.id" class="card overflow-clip">
        <header class="flex items-center gap-3 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <RouterLink :to="ledgerLink(group)" class="min-w-0 flex-1 truncate font-semibold hover:underline">
            {{ group.account.name }}
          </RouterLink>
          <span class="text-xs text-zinc-500 dark:text-zinc-400">{{ plural(group.count, 'invoice') }}</span>
          <span class="font-semibold tabular">{{ formatCents(group.amount) }}</span>
        </header>
        <div v-if="!group.records && loadFailed" class="flex items-center justify-between gap-3 px-4 py-3 text-sm text-zinc-500" role="alert">
          Could not load these invoices.
          <button type="button" class="btn btn-secondary btn-sm" @click="loadShown">
            Try again
          </button>
        </div>
        <SkeletonRows v-else-if="!group.records" :rows="Math.min(group.count, 3)" :label="`Loading the invoices of ${group.account.name}…`" />
        <ul v-else class="divide-y divide-zinc-100 dark:divide-zinc-800">
          <li v-for="record in group.records" :key="record.id">
            <RouterLink
              :to="ledgerLink(group, record)"
              class="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 px-4 py-2.5 text-sm transition-colors hover:bg-zinc-50 sm:grid-cols-[7.5rem_minmax(0,1fr)_4.5rem_8rem] dark:hover:bg-zinc-800/40"
            >
              <span class="text-zinc-500 tabular max-sm:order-3 max-sm:text-xs dark:text-zinc-400">{{ formatDate(record.invoiceDate) || 'No date' }}</span>
              <span class="min-w-0 max-sm:order-1">
                <span class="block truncate font-medium" :class="{ 'text-zinc-400 italic': !record.invoiceNo }">{{ record.invoiceNo || 'No invoice no.' }}</span>
                <span v-if="record.remark" class="block truncate text-xs text-zinc-500 dark:text-zinc-400">{{ record.remark }}</span>
              </span>
              <span class="text-right text-xs tabular max-sm:order-4" :class="ageClass(record)">{{ age(record) }}</span>
              <span class="text-right font-medium tabular max-sm:order-2">{{ formatCents(record.invoiceAmount) }}</span>
            </RouterLink>
          </li>
          <li v-if="!search && group.count > group.records.length" class="px-4 py-2.5 text-xs text-zinc-500 dark:text-zinc-400">
            The oldest {{ PENDING_PER_ACCOUNT }} are shown.
            <RouterLink :to="ledgerLink(group)" class="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              Open the ledger
            </RouterLink>
            for all {{ group.count.toLocaleString() }}.
          </li>
        </ul>
      </section>
      <div v-if="hasMore" :ref="sentinel" class="py-4 text-center text-xs text-zinc-500" aria-hidden="true">
        Loading more {{ info.many }}…
      </div>
    </div>

    <div v-else-if="searchFailed" class="card mt-4 flex flex-col items-center px-6 py-10 text-center text-sm" role="alert">
      <p class="font-medium">
        The search did not go through
      </p>
      <p class="mt-1 text-zinc-500 dark:text-zinc-400">
        {{ searchError?.message }}
      </p>
      <button type="button" class="btn btn-secondary mt-4" @click="runSearch(search)">
        Try again
      </button>
    </div>

    <div v-else-if="searchBusy" class="card mt-4">
      <LoadingState label="Searching…" />
    </div>

    <div v-else class="card mt-4">
      <EmptyState
        :title="search ? 'Nothing matches this search' : 'All invoices are paid'"
        :description="search ? undefined : 'Invoices without a cheque date will show up here.'"
      >
        <template #icon>
          <IconCheck class="size-5" />
        </template>
      </EmptyState>
    </div>
  </div>
</template>
