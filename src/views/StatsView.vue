<script setup lang="ts">
import type { AccountSummary } from '../../shared/types.ts'
import type { PeriodRow } from '~/lib/queries.ts'
import { useLocalStorage } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import IconChart from '~icons/lucide/chart-column'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import SegmentedControl from '~/components/SegmentedControl.vue'
import SkeletonRows from '~/components/SkeletonRows.vue'
import StatTile from '~/components/StatTile.vue'
import { accountPath, capitalize, useBook } from '~/lib/books.ts'
import { formatCents, formatMonth, plural } from '~/lib/format.ts'
import { useProgressive } from '~/lib/progressive.ts'
import { periodTotals } from '~/lib/queries.ts'
import { accountById, accountsByName, db, monthsByBook, sync } from '~/lib/store.ts'
import { toast } from '~/lib/toast.ts'

type Metric = 'invoiced' | 'paid'
type Grain = 'all' | 'year' | 'quarter' | 'month'

const { book, info } = useBook()
const metric = useLocalStorage<Metric>('account-records:stats-metric', 'invoiced')
const grain = useLocalStorage<Grain>('account-records:stats-grain', 'year')
const period = useLocalStorage('account-records:stats-period', '')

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

/** The period a month, `YYYY-MM`, falls in. */
function periodOf(month: string): string {
  if (grain.value === 'year')
    return month.slice(0, 4)
  if (grain.value === 'quarter')
    return `${month.slice(0, 4)}-Q${Math.floor((Number(month.slice(5, 7)) - 1) / 3) + 1}`
  return month
}

/** The first and last month of a period. */
function monthsOf(key: string): [string, string] {
  if (grain.value === 'year')
    return [`${key}-01`, `${key}-12`]
  if (grain.value === 'quarter') {
    const first = (Number(key.slice(6)) - 1) * 3 + 1
    const pad = (n: number): string => String(n).padStart(2, '0')
    return [`${key.slice(0, 4)}-${pad(first)}`, `${key.slice(0, 4)}-${pad(first + 2)}`]
  }
  return [key, key]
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
  for (const month of monthsByBook.value[book]) {
    const count = metric.value === 'invoiced'
      ? month.invoiceCount
      : month.chequeCount
    if (count > 0)
      keys.add(periodOf(month.month))
  }
  return [...keys].sort().reverse()
})

// Keep the selected period valid when the grain or the data changes.
watch(periods, (list) => {
  if (list.length && !list.includes(period.value))
    period.value = list[0]!
}, { immediate: true })

// All time comes from the totals kept per account; a period asks the server,
// which adds up its months.

const periodRows = ref<{ key: string, rows: PeriodRow[] } | null>(null)
const periodKey = computed(() => grain.value === 'all' || !periods.value.includes(period.value)
  ? null
  : `${metric.value}|${grain.value}|${period.value}`)

/** Requests on their way; a period stays on screen while it is read again. */
const fetching = ref(0)
/** The period that could not be loaded, with why. */
const failed = ref<{ key: string, message: string } | null>(null)

async function loadPeriod(): Promise<void> {
  const key = periodKey.value
  if (!key)
    return
  const [from, to] = monthsOf(period.value)
  fetching.value++
  try {
    const rows = await periodTotals(book, metric.value, from, to, db.revision)
    if (periodKey.value === key) {
      periodRows.value = { key, rows }
      failed.value = null
    }
  }
  catch (error) {
    const message = (error as Error).message
    if (periodKey.value !== key)
      return
    // A period already on screen stays; one that never loaded shows the failure.
    if (periodRows.value?.key === key)
      toast(`Could not update statistics: ${message}`, { tone: 'error' })
    else
      failed.value = { key, message }
  }
  finally {
    fetching.value--
  }
}

watch([
  periodKey,
  () => db.revision,
], loadPeriod, { immediate: true })

function retry(): void {
  failed.value = null
  void loadPeriod()
}

interface Row { account: AccountSummary, amount: number, count: number }

const result = computed(() => {
  let rows: Row[] = []
  if (grain.value === 'all') {
    for (const account of accountsByName.value[book]) {
      const amount = metric.value === 'invoiced'
        ? account.invoiced
        : account.paid
      const count = metric.value === 'invoiced'
        ? account.invoiceCount
        : account.chequeCount
      if (amount !== 0)
        rows.push({ account, amount, count })
    }
  }
  else if (periodRows.value && periodRows.value.key === periodKey.value) {
    rows = periodRows.value.rows.flatMap((row) => {
      const account = accountById.value.get(row.accountId)
      return account
        ? [
            { account, amount: row.amount, count: row.count },
          ]
        : []
    })
  }
  rows.sort((a, b) => b.amount - a.amount)
  let total = 0
  let count = 0
  let max = 0
  for (const row of rows) {
    total += row.amount
    count += row.count
    max = Math.max(max, row.amount)
  }
  return { rows, total, max, count }
})

const loadFailed = computed(() => periodKey.value !== null && failed.value?.key === periodKey.value)
const loading = computed(() => periodKey.value !== null && periodRows.value?.key !== periodKey.value && !loadFailed.value)
/** All time comes from the totals the server keeps, which catch up once local changes are saved. */
const updating = computed(() => !loading.value && (fetching.value > 0 || (periodKey.value === null && sync.pending > 0)))

// Thousands of accounts render a couple of hundred rows at a time.
const { limit, sentinel } = useProgressive({ step: 200, reset: periodKey })
const shownRows = computed(() => result.value.rows.slice(0, limit.value))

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
    <PageHeader title="Statistics" :eyebrow="info.title" :subtitle="`${metric === 'invoiced' ? 'Invoice amounts by invoice date' : 'Cheque amounts by cheque date'}, per ${info.one}`" />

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
      <StatTile :label="metric === 'invoiced' ? 'Total invoiced' : 'Total paid'" :value="loadFailed ? '—' : formatCents(result.total)" :hint="scope" :loading="loading" :updating="updating" />
      <StatTile :label="capitalize(info.many)" :value="loadFailed ? '—' : result.rows.length.toLocaleString('en-US')" :hint="loadFailed ? '' : plural(result.count, 'record')" :loading="loading" :updating="updating" />
      <StatTile class="max-lg:col-span-2" label="Largest" :value="largest ? largest.account.name : '—'" :hint="largest ? `${formatCents(largest.amount)} · ${share(largest.amount)}` : ''" :loading="loading" :updating="updating" />
    </div>

    <div class="card mt-4 overflow-clip">
      <table v-if="result.rows.length" class="w-full text-sm">
        <thead>
          <tr class="border-b border-zinc-100 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400 [&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium">
            <th class="text-left">
              {{ capitalize(info.one) }}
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
          <tr v-for="row in shownRows" :key="row.account.id" class="hover:bg-zinc-50 dark:hover:bg-zinc-800/40 [&>td]:px-4 [&>td]:py-2.5">
            <td class="max-w-0 truncate">
              <RouterLink :to="accountPath(row.account)" class="font-medium hover:underline" :title="`${row.account.name}: ${plural(row.count, 'record')}`">
                {{ row.account.name }}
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
          <tr v-if="shownRows.length < result.rows.length" :ref="sentinel" aria-hidden="true">
            <td colspan="4" class="text-center text-xs text-zinc-500">
              …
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
      <SkeletonRows v-else-if="loading" :rows="6" :label="`Loading statistics for ${scope}…`" />
      <div v-else-if="loadFailed" class="flex flex-col items-center px-6 py-10 text-center text-sm" role="alert">
        <p class="font-medium">
          Could not load statistics for {{ scope }}
        </p>
        <p class="mt-1 text-zinc-500 dark:text-zinc-400">
          {{ failed?.message }}
        </p>
        <button type="button" class="btn btn-secondary mt-4" @click="retry">
          Try again
        </button>
      </div>
      <EmptyState v-else title="Nothing in this period" :description="`No ${metric === 'invoiced' ? 'invoice' : 'cheque'} amounts are dated in ${scope}.`">
        <template #icon>
          <IconChart class="size-5" />
        </template>
      </EmptyState>
    </div>
  </div>
</template>
