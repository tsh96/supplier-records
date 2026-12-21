// What the assistant reads: accounts by name, records by invoice number, and
// the records of one account. Amounts go out as ringgit, "1234.56", which the
// model reads more reliably than cents.

import type { Book } from '../../shared/books.ts'
import type { LedgerRecord } from '../../shared/types.ts'
import { centsToPlain } from '../../shared/money.ts'
import { nameKey, searchNames, similarNames } from '../../shared/names.ts'
import { PENDING } from '../db.ts'

interface AccountRow {
  id: string
  book: Book
  name: string
  recordCount: number
  pendingCount: number
  pendingAmount: number
}

interface AliasRow {
  id: string
  accountId: string
  name: string
}

export interface AccountMatch {
  id: string
  book: Book
  name: string
  records: number
  unpaid: number
  unpaidAmount: string
  /** How the name was found. */
  match: string
}

const MATCHES_PER_NAME = 6

/**
 * Accounts each name may be: the same name, an alias the memory keeps, or a
 * name alike enough to be the same business, most likely first.
 */
export async function findAccounts(db: D1Database, names: string[], book: Book | null): Promise<{ name: string, matches: AccountMatch[] }[]> {
  const filter = book
    ? ' WHERE book = ?1'
    : ''
  const accountsQuery = db.prepare(`SELECT id, book, name, record_count AS recordCount, pending_count AS pendingCount,
    pending_amount AS pendingAmount FROM accounts${filter}`)
  const aliasesQuery = db.prepare(`SELECT a.id, a.account_id AS accountId, a.alias AS name FROM account_aliases a
    JOIN accounts c ON c.id = a.account_id${book
      ? ' WHERE c.book = ?1'
      : ''}`)
  const [accounts, aliases] = await db.batch<unknown>(book
    ? [
        accountsQuery.bind(book),
        aliasesQuery.bind(book),
      ]
    : [accountsQuery, aliasesQuery])
  const all = accounts!.results as AccountRow[]
  const others = aliases!.results as AliasRow[]
  const byId = new Map(all.map(account => [account.id, account]))
  const byKey = new Map<string, AccountRow[]>()
  for (const account of all) {
    const key = nameKey(account.name)
    byKey.set(key, [
      ...byKey.get(key) ?? [],
      account,
    ])
  }

  return names.map((name) => {
    const found = new Map<string, AccountMatch>()
    const add = (account: AccountRow | undefined, match: string): void => {
      if (account && !found.has(account.id) && found.size < MATCHES_PER_NAME) {
        found.set(account.id, {
          id: account.id,
          book: account.book,
          name: account.name,
          records: account.recordCount,
          unpaid: account.pendingCount,
          unpaidAmount: centsToPlain(account.pendingAmount),
          match,
        })
      }
    }
    const key = nameKey(name)
    for (const account of byKey.get(key) ?? [])
      add(account, 'same name')
    for (const alias of others) {
      if (nameKey(alias.name) === key)
        add(byId.get(alias.accountId), `alias "${alias.name}"`)
    }
    // Close matches only matter when the name itself is not there.
    if (found.size === 0) {
      for (const account of similarNames(name, all, MATCHES_PER_NAME))
        add(account, 'similar name')
      for (const alias of similarNames(name, others, MATCHES_PER_NAME))
        add(byId.get(alias.accountId), `similar to alias "${alias.name}"`)
      for (const account of searchNames(name, all).slice(0, MATCHES_PER_NAME))
        add(account, 'contains these words')
    }
    return {
      name,
      matches: [
        ...found.values(),
      ],
    }
  })
}

/** A record as the model reads it. */
export function recordForModel(record: LedgerRecord & { accountName?: string, book?: Book }): Record<string, unknown> {
  return {
    recordId: record.id,
    ...(record.accountName === undefined
      ? {}
      : { accountId: record.accountId, account: record.accountName, book: record.book }),
    invoiceDate: record.invoiceDate,
    invoiceNo: record.invoiceNo,
    invoiceAmount: centsToPlain(record.invoiceAmount),
    chequeDate: record.chequeDate,
    chequeNo: record.chequeNo,
    chequeAmount: centsToPlain(record.chequeAmount),
    remark: record.remark,
    paid: record.chequeDate !== null,
  }
}

const RECORD_COLUMNS = `r.id, r.account_id AS accountId, r.invoice_date AS invoiceDate, r.invoice_no AS invoiceNo,
  r.invoice_amount AS invoiceAmount, r.cheque_date AS chequeDate, r.cheque_no AS chequeNo,
  r.cheque_amount AS chequeAmount, r.remark, r.created_at AS createdAt, r.updated_at AS updatedAt`

/** "011575" and "11575" are one number on paper. */
function invoiceKey(value: string): string {
  const text = value.trim().toLowerCase().replace(/\s+/g, '')
  return /^\d+$/.test(text)
    ? text.replace(/^0+(?=\d)/, '')
    : text
}

/** Records with each invoice number, written with or without leading zeros. */
export async function findInvoices(db: D1Database, numbers: string[], book: Book | null): Promise<{ invoiceNo: string, records: Record<string, unknown>[] }[]> {
  const lookFor = new Set<string>()
  for (const number of numbers) {
    const text = number.trim()
    if (!text)
      continue
    lookFor.add(text)
    if (/^\d+$/.test(text)) {
      const bare = invoiceKey(text)
      lookFor.add(bare)
      for (let width = bare.length + 1; width <= Math.max(bare.length, 8); width++)
        lookFor.add(bare.padStart(width, '0'))
    }
  }
  const { results } = await db.prepare(`SELECT ${RECORD_COLUMNS}, a.name AS accountName, a.book FROM records r
    JOIN accounts a ON a.id = r.account_id
    WHERE r.invoice_no COLLATE NOCASE IN (SELECT value FROM json_each(?1))${book
      ? ' AND r.book = ?2'
      : ''}
    LIMIT 500`).bind(...(book
    ? [
        JSON.stringify([...lookFor]),
        book,
      ]
    : [
        JSON.stringify([...lookFor]),
      ])).all<LedgerRecord & { accountName: string, book: Book }>()
  return numbers.map(number => ({
    invoiceNo: number,
    records: results.filter(record => invoiceKey(record.invoiceNo) === invoiceKey(number)).map(recordForModel),
  }))
}

/** An account's records, newest invoice first; undated ones come last. */
export async function listRecords(db: D1Database, input: { accountId: string, from?: string | null, to?: string | null, unpaidOnly?: boolean, limit?: number }): Promise<{ total: number, records: Record<string, unknown>[] }> {
  const params: unknown[] = [input.accountId]
  let where = 'account_id = ?1'
  if (input.from) {
    params.push(input.from)
    where += ` AND invoice_date >= ?${params.length}`
  }
  if (input.to) {
    params.push(input.to)
    where += ` AND invoice_date <= ?${params.length}`
  }
  if (input.unpaidOnly)
    where += ` AND ${PENDING}`
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
  const [rows, count] = await db.batch<unknown>([
    db.prepare(`SELECT ${RECORD_COLUMNS.replaceAll('r.', '')} FROM records WHERE ${where}
      ORDER BY invoice_date DESC, rowid DESC LIMIT ${limit}`).bind(...params),
    db.prepare(`SELECT COUNT(*) AS total FROM records WHERE ${where}`).bind(...params),
  ])
  return {
    total: (count!.results[0] as { total: number }).total,
    records: (rows!.results as LedgerRecord[]).map(recordForModel),
  }
}
