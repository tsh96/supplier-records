<script setup lang="ts">
import { computed, ref } from 'vue'
import IconChevronLeft from '~icons/lucide/chevron-left'
import IconChevronRight from '~icons/lucide/chevron-right'
import IconStore from '~icons/lucide/store'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import StatTile from '~/components/StatTile.vue'
import StatusBadge from '~/components/StatusBadge.vue'
import { formatCents, formatDate, plural } from '~/lib/format.ts'
import { db, pendingBySupplier, pendingTotals, supplierById } from '~/lib/store.ts'
import { ui } from '~/lib/ui.ts'
import { isPaid } from '../../shared/types.ts'

const year = ref(new Date().getFullYear())

const yearTotals = computed(() => {
  const prefix = String(year.value)
  let invoiced = 0
  let paid = 0
  let invoices = 0
  let cheques = 0
  for (const record of db.records) {
    if (record.invoiceDate?.startsWith(prefix)) {
      invoiced += record.invoiceAmount
      invoices++
    }
    if (record.chequeDate?.startsWith(prefix)) {
      paid += record.chequeAmount
      cheques++
    }
  }
  return { invoiced, paid, invoices, cheques }
})

const largestUnpaid = computed(() => [
  ...pendingBySupplier.value.entries(),
]
  .map(([id, totals]) => ({
    supplier: supplierById.value.get(id),
    ...totals,
  }))
  .filter(row => row.supplier)
  .sort((a, b) => b.amount - a.amount)
  .slice(0, 8))

// Newest invoice dates first; creation order breaks ties. Not by change time: after a migration every row shares one.
const latest = computed(() => db.records
  .filter(record => record.invoiceDate)
  .sort((a, b) => b.invoiceDate!.localeCompare(a.invoiceDate!) || b.createdAt - a.createdAt)
  .slice(0, 8)
  .map(record => ({
    record,
    supplier: supplierById.value.get(record.supplierId),
  })))
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Overview">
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

    <template v-if="db.suppliers.length">
      <div class="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile :label="`Invoiced in ${year}`" :value="formatCents(yearTotals.invoiced)" :hint="plural(yearTotals.invoices, 'invoice')" />
        <StatTile :label="`Paid in ${year}`" :value="formatCents(yearTotals.paid)" :hint="plural(yearTotals.cheques, 'cheque')" />
        <StatTile label="Unpaid now" :value="formatCents(pendingTotals.amount)" :hint="plural(pendingTotals.count, 'invoice')" />
        <StatTile label="Suppliers" :value="String(db.suppliers.length)" :hint="plural(db.records.length, 'record')" />
      </div>

      <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section class="card overflow-clip">
          <header class="flex items-center justify-between border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 class="text-sm font-semibold">
              Largest unpaid balances
            </h2>
            <RouterLink to="/pending" class="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              All pending
            </RouterLink>
          </header>
          <ul v-if="largestUnpaid.length" class="divide-y divide-zinc-100 dark:divide-zinc-800">
            <li v-for="row in largestUnpaid" :key="row.supplier!.id">
              <RouterLink :to="`/suppliers/${row.supplier!.id}`" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-medium">{{ row.supplier!.name }}</span>
                  <span class="block text-xs text-zinc-500 sm:hidden dark:text-zinc-400">{{ plural(row.count, 'invoice') }}</span>
                </span>
                <span class="text-xs text-zinc-500 max-sm:hidden dark:text-zinc-400">{{ plural(row.count, 'invoice') }}</span>
                <span class="text-right font-medium tabular sm:w-28">{{ formatCents(row.amount) }}</span>
              </RouterLink>
            </li>
          </ul>
          <p v-else class="px-4 py-8 text-center text-sm text-zinc-500">
            Nothing is waiting to be paid.
          </p>
        </section>

        <section class="card overflow-clip">
          <header class="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 class="text-sm font-semibold">
              Latest invoices
            </h2>
          </header>
          <ul v-if="latest.length" class="divide-y divide-zinc-100 dark:divide-zinc-800">
            <li v-for="{ record, supplier } in latest" :key="record.id">
              <RouterLink :to="`/suppliers/${record.supplierId}?year=${record.invoiceDate!.slice(0, 4)}`" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-medium">{{ record.invoiceNo || 'No invoice no.' }}</span>
                  <span class="block truncate text-xs text-zinc-500 dark:text-zinc-400">{{ supplier?.name }} · {{ formatDate(record.invoiceDate) }}</span>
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
      <EmptyState title="No suppliers yet" description="Add a supplier to start recording invoices, or import a backup from the old app in Settings.">
        <template #icon>
          <IconStore class="size-5" />
        </template>
        <div class="flex flex-wrap justify-center gap-2">
          <button type="button" class="btn btn-primary" @click="ui.newSupplierOpen = true">
            New supplier
          </button>
          <RouterLink to="/settings" class="btn btn-secondary">
            Import backup
          </RouterLink>
        </div>
      </EmptyState>
    </div>
  </div>
</template>
