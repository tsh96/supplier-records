<script setup lang="ts">
import type { LedgerRecord, Supplier } from '../../shared/types.ts'
import { computed, ref } from 'vue'
import IconCheck from '~icons/lucide/circle-check'
import IconSearch from '~icons/lucide/search'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import StatTile from '~/components/StatTile.vue'
import { formatCents, formatDate, plural } from '~/lib/format.ts'
import { pendingTotals, recordsBySupplier, suppliersByName } from '~/lib/store.ts'
import { daysBetween, today } from '../../shared/dates.ts'
import { isPending } from '../../shared/types.ts'

interface Group {
  supplier: Supplier
  records: LedgerRecord[]
  amount: number
}

const query = ref('')
const todayDate = today()

const groups = computed<Group[]>(() => {
  const q = query.value.trim().toLowerCase()
  const result: Group[] = []
  for (const supplier of suppliersByName.value) {
    const records = (recordsBySupplier.value.get(supplier.id) ?? []).filter(isPending)
    if (records.length === 0)
      continue
    if (q && !supplier.name.toLowerCase().includes(q) && !records.some(r => `${r.invoiceNo}\n${r.remark}`.toLowerCase().includes(q)))
      continue
    records.sort((a, b) => (a.invoiceDate ?? '9999').localeCompare(b.invoiceDate ?? '9999'))
    result.push({
      supplier,
      records,
      amount: records.reduce((sum, r) => sum + r.invoiceAmount, 0),
    })
  }
  return result
})

const oldest = computed(() => {
  let date: string | null = null
  for (const group of groups.value) {
    const first = group.records[0]?.invoiceDate
    if (first && (!date || first < date))
      date = first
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
  const year = record?.invoiceDate?.slice(0, 4)
  return year
    ? `/suppliers/${group.supplier.id}?year=${year}`
    : `/suppliers/${group.supplier.id}`
}
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Pending invoices" subtitle="Invoices without a cheque date, across all years" />

    <div class="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
      <StatTile label="Unpaid amount" :value="formatCents(pendingTotals.amount)" :hint="plural(pendingTotals.count, 'invoice')" />
      <StatTile label="Suppliers owed" :value="String(groups.length)" :hint="query ? 'matching the search' : 'with unpaid invoices'" />
      <StatTile class="max-lg:col-span-2" label="Oldest unpaid" :value="oldest ? formatDate(oldest) : '—'" :hint="oldest ? `${daysBetween(oldest, todayDate)} days ago` : ''" />
    </div>

    <label v-if="pendingTotals.count" class="relative mt-4 block sm:w-80">
      <span class="sr-only">Search pending invoices</span>
      <IconSearch class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
      <input v-model="query" type="search" class="input pl-9" placeholder="Search supplier, invoice or remark">
    </label>

    <div v-if="groups.length" class="mt-4 space-y-4">
      <section v-for="group in groups" :key="group.supplier.id" class="card overflow-clip">
        <header class="flex items-center gap-3 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <RouterLink :to="ledgerLink(group)" class="min-w-0 flex-1 truncate font-semibold hover:underline">
            {{ group.supplier.name }}
          </RouterLink>
          <span class="text-xs text-zinc-500 dark:text-zinc-400">{{ plural(group.records.length, 'invoice') }}</span>
          <span class="font-semibold tabular">{{ formatCents(group.amount) }}</span>
        </header>
        <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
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
        </ul>
      </section>
    </div>

    <div v-else class="card mt-4">
      <EmptyState
        :title="query ? 'Nothing matches this search' : 'All invoices are paid'"
        :description="query ? undefined : 'Invoices without a cheque date will show up here.'"
      >
        <template #icon>
          <IconCheck class="size-5" />
        </template>
      </EmptyState>
    </div>
  </div>
</template>
