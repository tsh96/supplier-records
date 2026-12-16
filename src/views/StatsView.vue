<script setup lang="ts">
import type { LedgerRecord, Supplier } from '../../shared/types.ts'
import { useLocalStorage } from '@vueuse/core'
import { computed, watch } from 'vue'
import IconChart from '~icons/lucide/chart-column'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import SegmentedControl from '~/components/SegmentedControl.vue'
import StatTile from '~/components/StatTile.vue'
import { formatCents, formatMonth, plural } from '~/lib/format.ts'
import { db, supplierById } from '~/lib/store.ts'
import { monthKey, quarterKey } from '../../shared/dates.ts'

type Metric = 'invoiced' | 'paid'
type Grain = 'all' | 'year' | 'quarter' | 'month'

const metric = useLocalStorage<Metric>('supplier-records:stats-metric', 'invoiced')
const grain = useLocalStorage<Grain>('supplier-records:stats-grain', 'year')
const period = useLocalStorage('supplier-records:stats-period', '')

const metricOptions = [
  { value: 'invoiced', label: 'Invoiced' },
  { value: 'paid', label: 'Paid' },
] as const
const grainOptions = [
  { value: 'all', label: 'All time' },
  { value: 'year', label: 'Year' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'month', label: 'Month' },
] as const

function dateOf(record: LedgerRecord): string | null {
  return metric.value === 'invoiced'
    ? record.invoiceDate
    : record.chequeDate
}

function amountOf(record: LedgerRecord): number {
  return metric.value === 'invoiced'
    ? record.invoiceAmount
    : record.chequeAmount
}

function periodOf(date: string): string {
  if (grain.value === 'year')
    return date.slice(0, 4)
  if (grain.value === 'quarter')
    return quarterKey(date)
  return monthKey(date)
}

function periodLabel(key: string): string {
  if (grain.value === 'quarter')
    return `${key.slice(5)} ${key.slice(0, 4)}`
  if (grain.value === 'month')
    return formatMonth(key)
  return key
}

const periods = computed(() => {
  if (grain.value === 'all')
    return []
  const keys = new Set<string>()
  for (const record of db.records) {
    const date = dateOf(record)
    if (date)
      keys.add(periodOf(date))
  }
  return [...keys].sort().reverse()
})

// Keep the selected period valid when the grain or the data changes.
watch(periods, (list) => {
  if (list.length && !list.includes(period.value))
    period.value = list[0]!
}, { immediate: true })

interface Row { supplier: Supplier, amount: number, count: number }

const result = computed(() => {
  const totals = new Map<string, Row>()
  let total = 0
  for (const record of db.records) {
    const date = dateOf(record)
    if (!date || (grain.value !== 'all' && periodOf(date) !== period.value))
      continue
    const amount = amountOf(record)
    if (amount === 0)
      continue
    const supplier = supplierById.value.get(record.supplierId)
    if (!supplier)
      continue
    const row = totals.get(supplier.id) ?? { supplier, amount: 0, count: 0 }
    row.amount += amount
    row.count++
    totals.set(supplier.id, row)
    total += amount
  }
  const rows = [
    ...totals.values(),
  ].sort((a, b) => b.amount - a.amount)
  const max = Math.max(0, ...rows.map(r => r.amount))
  return {
    rows,
    total,
    max,
    count: rows.reduce((n, r) => n + r.count, 0),
  }
})

const scope = computed(() => grain.value === 'all'
  ? 'All time'
  : period.value
    ? periodLabel(period.value)
    : '—')
const largest = computed(() => result.value.rows[0])

function share(amount: number): string {
  if (result.value.total <= 0)
    return ''
  return `${((amount / result.value.total) * 100).toFixed(1)}%`
}

function barWidth(amount: number): string {
  return result.value.max > 0
    ? `${Math.max(0, (amount / result.value.max) * 100)}%`
    : '0%'
}
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Statistics" :subtitle="`${metric === 'invoiced' ? 'Invoice amounts by invoice date' : 'Cheque amounts by cheque date'}, per supplier`" />

    <div class="mt-5 flex flex-wrap items-center gap-2">
      <SegmentedControl v-model="metric" :options="metricOptions" label="Amount" />
      <SegmentedControl v-model="grain" :options="grainOptions" label="Period" />
      <template v-if="grain !== 'all'">
        <label class="sr-only" for="stats-period">Period</label>
        <select id="stats-period" v-model="period" class="input w-44" :disabled="!periods.length">
          <option v-for="key in periods" :key="key" :value="key">
            {{ periodLabel(key) }}
          </option>
        </select>
      </template>
    </div>

    <div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
      <StatTile :label="metric === 'invoiced' ? 'Total invoiced' : 'Total paid'" :value="formatCents(result.total)" :hint="scope" />
      <StatTile label="Suppliers" :value="String(result.rows.length)" :hint="plural(result.count, 'record')" />
      <StatTile class="max-lg:col-span-2" label="Largest" :value="largest ? largest.supplier.name : '—'" :hint="largest ? `${formatCents(largest.amount)} · ${share(largest.amount)}` : ''" />
    </div>

    <div class="card mt-4 overflow-clip">
      <table v-if="result.rows.length" class="w-full text-sm">
        <thead>
          <tr class="border-b border-zinc-100 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400 [&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium">
            <th class="text-left">
              Supplier
            </th>
            <th class="hidden w-[40%] text-left sm:table-cell">
              <span class="sr-only">Share of total</span>
            </th>
            <th class="text-right">
              Amount
            </th>
            <th class="w-16 text-right">
              Share
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-zinc-100 dark:divide-zinc-800">
          <tr v-for="row in result.rows" :key="row.supplier.id" class="hover:bg-zinc-50 dark:hover:bg-zinc-800/40 [&>td]:px-4 [&>td]:py-2.5">
            <td class="max-w-0 truncate">
              <RouterLink :to="`/suppliers/${row.supplier.id}`" class="font-medium hover:underline" :title="`${row.supplier.name}: ${plural(row.count, 'record')}`">
                {{ row.supplier.name }}
              </RouterLink>
            </td>
            <td class="hidden sm:table-cell">
              <div class="h-2 rounded-full bg-indigo-100/70 dark:bg-indigo-500/15">
                <div class="h-full rounded-full bg-indigo-500 dark:bg-indigo-400" :style="{ width: barWidth(row.amount) }" />
              </div>
            </td>
            <td class="text-right font-medium whitespace-nowrap tabular">
              {{ formatCents(row.amount) }}
            </td>
            <td class="text-right text-xs text-zinc-500 tabular dark:text-zinc-400">
              {{ share(row.amount) }}
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="border-t border-zinc-200 bg-zinc-50/80 font-semibold dark:border-zinc-800 dark:bg-zinc-800/30 [&>td]:px-4 [&>td]:py-2.5">
            <td>Total</td>
            <td class="hidden sm:table-cell" />
            <td class="text-right whitespace-nowrap tabular">
              {{ formatCents(result.total) }}
            </td>
            <td class="text-right text-xs text-zinc-500 tabular dark:text-zinc-400">
              {{ result.total > 0 ? '100%' : '' }}
            </td>
          </tr>
        </tfoot>
      </table>
      <EmptyState v-else title="Nothing in this period" :description="`No ${metric === 'invoiced' ? 'invoice' : 'cheque'} amounts are dated in ${scope}.`">
        <template #icon>
          <IconChart class="size-5" />
        </template>
      </EmptyState>
    </div>
  </div>
</template>
