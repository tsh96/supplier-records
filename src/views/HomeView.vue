<script setup lang="ts">
import type { LedgerRecord } from '../../shared/types.ts'
import { watchDebounced } from '@vueuse/core'
import { computed, ref } from 'vue'
import IconChevronLeft from '~icons/lucide/chevron-left'
import IconChevronRight from '~icons/lucide/chevron-right'
import AppSpinner from '~/components/AppSpinner.vue'
import BookIcon from '~/components/BookIcon.vue'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import SkeletonRows from '~/components/SkeletonRows.vue'
import StatTile from '~/components/StatTile.vue'
import StatusBadge from '~/components/StatusBadge.vue'
import { accountPath, bookPath, capitalize, useBook } from '~/lib/books.ts'
import { formatCents, formatDate, plural } from '~/lib/format.ts'
import { latestInvoices, latestOf } from '~/lib/queries.ts'
import { accountById, accountsByName, db, monthsByBook, sync, totals } from '~/lib/store.ts'
import { ui } from '~/lib/ui.ts'
import { isPaid } from '../../shared/types.ts'

const { book, info } = useBook()
const year = ref(new Date().getFullYear())
const accounts = computed(() => accountsByName.value[book])
const bookTotals = computed(() => totals.value[book])

const yearTotals = computed(() => {
  const prefix = `${year.value}-`
  let invoiced = 0
  let paid = 0
  let invoices = 0
  let cheques = 0
  for (const month of monthsByBook.value[book]) {
    if (month.month.startsWith(prefix)) {
      invoiced += month.invoiced
      paid += month.paid
      invoices += month.invoiceCount
      cheques += month.chequeCount
    }
  }
  return { invoiced, paid, invoices, cheques }
})

const largestUnpaid = computed(() => accounts.value
  .filter(a => a.pendingCount > 0)
  .sort((a, b) => b.pendingAmount - a.pendingAmount)
  .slice(0, 8))

/** The totals come from the server, so they catch up once local changes are saved. */
const saving = computed(() => sync.pending > 0)

// Newest invoice dates first; creation order breaks ties. Not by change time: after a migration every row shares one.
const cachedLatest = latestOf(book, db.revision)
const latestRecords = ref<LedgerRecord[]>(cachedLatest ?? [])
const latestState = ref<'loading' | 'ready' | 'error'>(cachedLatest ? 'ready' : 'loading')
const latestLoading = ref(false)

async function loadLatest(): Promise<void> {
  latestLoading.value = true
  try {
    latestRecords.value = await latestInvoices(book, db.revision)
    latestState.value = 'ready'
  }
  catch {
    // A list already shown stays; the next change tries again.
    if (latestState.value !== 'ready')
      latestState.value = 'error'
  }
  finally {
    latestLoading.value = false
  }
}

function retryLatest(): void {
  latestState.value = 'loading'
  void loadLatest()
}

// Load at once, then again shortly after changes stop.
void loadLatest()
watchDebounced(() => db.revision, loadLatest, { debounce: 500 })

const latest = computed(() => latestRecords.value.map(record => ({
  record,
  account: accountById.value.get(record.accountId),
})))
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Overview" :eyebrow="info.title">
      <template #actions>
        <div class="inline-flex h-9 items-center rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-700 dark:bg-zinc-900">
          <button type="button" class="btn btn-sm btn-icon btn-ghost" aria-label="Previous year" @click="year--">
            <IconChevronLeft class="size-4" />
          </button>
          <span class="w-12 text-center text-sm font-medium tabular">{{ year }}</span>
          <button type="button" class="btn btn-sm btn-icon btn-ghost" aria-label="Next year" @click="year++">
            <IconChevronRight class="size-4" />
          </button>
        </div>
      </template>
    </PageHeader>

    <template v-if="accounts.length">
      <div class="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile :label="`Invoiced in ${year}`" :value="formatCents(yearTotals.invoiced)" :hint="plural(yearTotals.invoices, 'invoice')" :updating="saving" />
        <StatTile :label="`Paid in ${year}`" :value="formatCents(yearTotals.paid)" :hint="plural(yearTotals.cheques, 'cheque')" :updating="saving" />
        <StatTile label="Unpaid now" :value="formatCents(bookTotals.pendingAmount)" :hint="plural(bookTotals.pendingCount, 'invoice')" :updating="saving" />
        <StatTile :label="capitalize(info.many)" :value="accounts.length.toLocaleString()" :hint="plural(bookTotals.records, 'record')" :updating="saving" />
      </div>

      <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section class="card overflow-clip">
          <header class="flex items-center justify-between border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 class="text-sm font-semibold">
              Largest unpaid balances
            </h2>
            <RouterLink :to="bookPath(book, 'pending')" class="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              All pending
            </RouterLink>
          </header>
          <ul v-if="largestUnpaid.length" class="divide-y divide-zinc-100 dark:divide-zinc-800">
            <li v-for="row in largestUnpaid" :key="row.id">
              <RouterLink :to="accountPath(row)" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-medium">{{ row.name }}</span>
                  <span class="block text-xs text-zinc-500 sm:hidden dark:text-zinc-400">{{ plural(row.pendingCount, 'invoice') }}</span>
                </span>
                <span class="text-xs text-zinc-500 max-sm:hidden dark:text-zinc-400">{{ plural(row.pendingCount, 'invoice') }}</span>
                <span class="text-right font-medium tabular sm:w-28">{{ formatCents(row.pendingAmount) }}</span>
              </RouterLink>
            </li>
          </ul>
          <p v-else class="px-4 py-8 text-center text-sm text-zinc-500">
            Nothing is waiting to be paid.
          </p>
        </section>

        <section class="card overflow-clip">
          <header class="flex items-center justify-between border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 class="text-sm font-semibold">
              Latest invoices
            </h2>
            <span v-if="latestLoading && latestState === 'ready'" class="animate-appear text-zinc-400" title="Updating…">
              <AppSpinner class="size-3.5" />
              <span class="sr-only">Updating</span>
            </span>
          </header>
          <SkeletonRows v-if="latestState === 'loading'" :rows="5" label="Loading the latest invoices…" />
          <div v-else-if="latestState === 'error'" class="px-4 py-8 text-center text-sm text-zinc-500" role="alert">
            <p>Could not load the latest invoices.</p>
            <button type="button" class="btn btn-secondary btn-sm mt-3" @click="retryLatest">
              Try again
            </button>
          </div>
          <ul v-else-if="latest.length" class="divide-y divide-zinc-100 dark:divide-zinc-800">
            <li v-for="{ record, account } in latest" :key="record.id">
              <RouterLink :to="accountPath({ id: record.accountId, book }, record.invoiceDate!.slice(0, 4))" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-medium">{{ record.invoiceNo || 'No invoice no.' }}</span>
                  <span class="block truncate text-xs text-zinc-500 dark:text-zinc-400">{{ account?.name }} · {{ formatDate(record.invoiceDate) }}</span>
                </span>
                <span class="flex flex-col items-end gap-1 sm:flex-row-reverse sm:items-center sm:gap-3">
                  <span class="text-right font-medium tabular sm:w-28">{{ formatCents(record.invoiceAmount) }}</span>
                  <StatusBadge :paid="isPaid(record)" />
                </span>
              </RouterLink>
            </li>
          </ul>
          <p v-else class="px-4 py-8 text-center text-sm text-zinc-500">
            No dated invoices yet.
          </p>
        </section>
      </div>
    </template>

    <div v-else class="card mt-5">
      <EmptyState :title="`No ${info.many} yet`" :description="`Add a ${info.one} to start recording invoices, or import a backup from the old app in Settings.`">
        <template #icon>
          <BookIcon :book="book" class="size-5" />
        </template>
        <div class="flex flex-wrap justify-center gap-2">
          <button type="button" class="btn btn-primary" @click="ui.newAccountOpen = true">
            New {{ info.one }}
          </button>
          <RouterLink to="/settings" class="btn btn-secondary">
            Import backup
          </RouterLink>
        </div>
      </EmptyState>
    </div>
  </div>
</template>
