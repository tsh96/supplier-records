// Reads that span the accounts of a book: pending invoices, the latest
// invoices and statistics. Answers are cached against the revisions they were
// read at, so they are reused until something they cover changes.

import type { Book } from '../../shared/books.ts'
import type { AccountSummary, LedgerRecord } from '../../shared/types.ts'
import { shallowReactive } from 'vue'
import { api } from './api.ts'
import { onClear } from './store.ts'

// Pending invoices of an account

/** The server sends at most this many pending invoices per account. */
export const PENDING_PER_ACCOUNT = 500

const pending = shallowReactive(new Map<string, { revision: number, records: LedgerRecord[] }>())
const loadingPending = new Set<string>()

/** Undated invoices last. */
export function sortPending(records: LedgerRecord[]): LedgerRecord[] {
  return records.sort((a, b) => (a.invoiceDate ?? '9999').localeCompare(b.invoiceDate ?? '9999'))
}

/** An account's pending invoices if loaded at its current revision. */
export function pendingOf(account: AccountSummary): LedgerRecord[] | undefined {
  const entry = pending.get(account.id)
  return entry && entry.revision === account.revision
    ? entry.records
    : undefined
}

/** Loads pending invoices for the accounts not loaded yet, a few accounts per request. */
export async function loadPending(accounts: AccountSummary[]): Promise<void> {
  const wanted = accounts.filter(a => a.pendingCount > 0 && !pendingOf(a) && !loadingPending.has(a.id))
  const batches: AccountSummary[][] = []
  let batch: AccountSummary[] = []
  let size = 0
  for (const account of wanted) {
    batch.push(account)
    size += Math.min(account.pendingCount, PENDING_PER_ACCOUNT)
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
      const { records } = await api<{ records: LedgerRecord[] }>('GET', `/pending?accounts=${ids}`)
      const byAccount = new Map(group.map(a => [a.id, [] as LedgerRecord[]]))
      for (const record of records)
        byAccount.get(record.accountId)?.push(record)
      for (const [id, list] of byAccount) {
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

/** Pending invoices of a book whose account, invoice number or remark contains `query`. */
export function searchPending(book: Book, query: string): Promise<PendingSearch> {
  return api<PendingSearch>('GET', `/pending?book=${book}&q=${encodeURIComponent(query)}`)
}

// Latest invoices and statistics

const latest = new Map<Book, { revision: number, records: LedgerRecord[] }>()

/** A book's latest invoices if loaded at database revision `revision`. */
export function latestOf(book: Book, revision: number | null): LedgerRecord[] | undefined {
  const entry = latest.get(book)
  return entry && entry.revision === revision
    ? entry.records
    : undefined
}

export async function latestInvoices(book: Book, revision: number | null): Promise<LedgerRecord[]> {
  const cached = latestOf(book, revision)
  if (cached)
    return cached
  const { records } = await api<{ records: LedgerRecord[] }>('GET', `/latest?book=${book}`)
  if (revision !== null)
    latest.set(book, { revision, records })
  return records
}

export interface PeriodRow { accountId: string, amount: number, count: number }

const periods = new Map<string, { revision: number, rows: PeriodRow[] }>()

/** Totals per account of a book for the months `from`–`to`, `YYYY-MM`, read at database revision `revision`. */
export async function periodTotals(book: Book, metric: 'invoiced' | 'paid', from: string, to: string, revision: number | null): Promise<PeriodRow[]> {
  const key = `${book}|${metric}|${from}|${to}`
  const cached = periods.get(key)
  if (cached && revision !== null && cached.revision === revision)
    return cached.rows
  const { rows } = await api<{ rows: PeriodRow[] }>('GET', `/stats?book=${book}&metric=${metric}&from=${from}&to=${to}`)
  if (revision !== null)
    periods.set(key, { revision, rows })
  return rows
}

onClear(() => {
  pending.clear()
  periods.clear()
  latest.clear()
})
