// Reads that span suppliers: pending invoices, the latest invoices and
// statistics. Answers are cached against the revisions they were read at,
// so they are reused until something they cover changes.

import type { LedgerRecord, SupplierSummary } from '../../shared/types.ts'
import { shallowReactive } from 'vue'
import { api } from './api.ts'
import { onClear } from './store.ts'

// Pending invoices of a supplier

/** The server sends at most this many pending invoices per supplier. */
export const PENDING_PER_SUPPLIER = 500

const pending = shallowReactive(new Map<string, { revision: number, records: LedgerRecord[] }>())
const loadingPending = new Set<string>()

/** Undated invoices last. */
export function sortPending(records: LedgerRecord[]): LedgerRecord[] {
  return records.sort((a, b) => (a.invoiceDate ?? '9999').localeCompare(b.invoiceDate ?? '9999'))
}

/** A supplier's pending invoices if loaded at its current revision. */
export function pendingOf(supplier: SupplierSummary): LedgerRecord[] | undefined {
  const entry = pending.get(supplier.id)
  return entry && entry.revision === supplier.revision
    ? entry.records
    : undefined
}

/** Loads pending invoices for the suppliers not loaded yet, a few suppliers per request. */
export async function loadPending(suppliers: SupplierSummary[]): Promise<void> {
  const wanted = suppliers.filter(s => s.pendingCount > 0 && !pendingOf(s) && !loadingPending.has(s.id))
  const batches: SupplierSummary[][] = []
  let batch: SupplierSummary[] = []
  let size = 0
  for (const supplier of wanted) {
    batch.push(supplier)
    size += Math.min(supplier.pendingCount, PENDING_PER_SUPPLIER)
    if (batch.length === 50 || size >= 1000) {
      batches.push(batch)
      batch = []
      size = 0
    }
  }
  if (batch.length)
    batches.push(batch)

  await Promise.all(batches.map(async (group) => {
    const revisions = new Map(group.map(s => [s.id, s.revision]))
    group.forEach(s => loadingPending.add(s.id))
    try {
      const ids = encodeURIComponent(JSON.stringify(group.map(s => s.id)))
      const { records } = await api<{ records: LedgerRecord[] }>('GET', `/pending?suppliers=${ids}`)
      const bySupplier = new Map(group.map(s => [s.id, [] as LedgerRecord[]]))
      for (const record of records)
        bySupplier.get(record.supplierId)?.push(record)
      for (const [id, list] of bySupplier) {
        pending.set(id, {
          revision: revisions.get(id)!,
          records: sortPending(list),
        })
      }
    }
    finally {
      group.forEach(s => loadingPending.delete(s.id))
    }
  }))
}

export interface PendingSearch { records: LedgerRecord[], truncated: boolean }

/** Pending invoices whose supplier, invoice number or remark contains `query`. */
export function searchPending(query: string): Promise<PendingSearch> {
  return api<PendingSearch>('GET', `/pending?q=${encodeURIComponent(query)}`)
}

// Latest invoices and statistics

let latest: { revision: number, records: LedgerRecord[] } | null = null

/** The latest invoices if loaded at database revision `revision`. */
export function latestOf(revision: number | null): LedgerRecord[] | undefined {
  return latest && latest.revision === revision
    ? latest.records
    : undefined
}

export async function latestInvoices(revision: number | null): Promise<LedgerRecord[]> {
  const cached = latestOf(revision)
  if (cached)
    return cached
  const { records } = await api<{ records: LedgerRecord[] }>('GET', '/latest')
  if (revision !== null)
    latest = { revision, records }
  return records
}

export interface PeriodRow { supplierId: string, amount: number, count: number }

const periods = new Map<string, { revision: number, rows: PeriodRow[] }>()

/** Totals per supplier for the months `from`–`to`, `YYYY-MM`, read at database revision `revision`. */
export async function periodTotals(metric: 'invoiced' | 'paid', from: string, to: string, revision: number | null): Promise<PeriodRow[]> {
  const key = `${metric}|${from}|${to}`
  const cached = periods.get(key)
  if (cached && revision !== null && cached.revision === revision)
    return cached.rows
  const { rows } = await api<{ rows: PeriodRow[] }>('GET', `/stats?metric=${metric}&from=${from}&to=${to}`)
  if (revision !== null)
    periods.set(key, { revision, rows })
  return rows
}

onClear(() => {
  pending.clear()
  periods.clear()
  latest = null
})
