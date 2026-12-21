// Reads backup files: the v3 format this app writes, with every book; the v2
// format of the supplier-only version before it; and the files the old
// localStorage apps (v1.x) downloaded from their "Backup" buttons, a JSON
// array of suppliers or an object of customers.

import type { Book } from './books.ts'
import type { Account, BackupFile, LedgerRecord, Snapshot } from './types.ts'
import { BOOK_INFO, BOOKS, isBook } from './books.ts'
import { isValidDate, localDateString } from './dates.ts'
import { newId as randomId } from './ids.ts'
import { toCents } from './money.ts'

export type BackupKind = 'v3' | 'v2' | 'legacy-suppliers' | 'legacy-customers'

export interface ParsedBackup {
  kind: BackupKind
  snapshot: Snapshot
  /** The book a single-book file goes into, which the person can change; null when the file has every book. */
  book: Book | null
  warnings: string[]
}

export interface ParseOptions {
  /** Used for createdAt/updatedAt of converted rows. */
  now?: number
  newId?: () => string
}

export function isBackupFile(data: unknown): data is BackupFile {
  return isObject(data) && data.format === 'account-records' && data.version === 3
    && Array.isArray(data.accounts) && Array.isArray(data.records)
}

interface V2File {
  suppliers: { id: string, name: string, createdAt: number, updatedAt: number }[]
  records: (Omit<LedgerRecord, 'accountId'> & { supplierId: string })[]
}

function isV2File(data: unknown): data is V2File {
  return isObject(data) && data.format === 'supplier-records' && data.version === 2
    && Array.isArray(data.suppliers) && Array.isArray(data.records)
}

/** The old supplier app: an array of `{ supplierName, items }`. */
export function isLegacyBackup(data: unknown): data is unknown[] {
  return Array.isArray(data) && data.every(item => isObject(item) && 'supplierName' in item && Array.isArray(item.items))
}

/** The old customer apps, both the customer and the government one: `{ customerAccounts: [{ customerName, items }] }`. */
export function isLegacyCustomerBackup(data: unknown): data is { customerAccounts: unknown[] } {
  return isObject(data) && Array.isArray(data.customerAccounts)
    && data.customerAccounts.every(item => isObject(item) && 'customerName' in item && Array.isArray(item.items))
}

/** Detects the format and returns a snapshot ready to import. */
export function parseBackup(data: unknown, options: ParseOptions = {}): ParsedBackup {
  if (isBackupFile(data)) {
    return {
      kind: 'v3',
      snapshot: { accounts: data.accounts, records: data.records },
      book: null,
      warnings: [],
    }
  }
  if (isV2File(data)) {
    return {
      kind: 'v2',
      snapshot: {
        accounts: data.suppliers.map(s => ({
          id: s.id,
          book: 'supplier' as const,
          name: s.name,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        })),
        records: data.records.map(({ supplierId, ...record }) => ({ ...record, accountId: supplierId })),
      },
      book: 'supplier',
      warnings: [],
    }
  }
  if (isLegacyBackup(data)) {
    return {
      kind: 'legacy-suppliers',
      book: 'supplier',
      ...convertLegacyBackup(data, 'supplier', options),
    }
  }
  if (isLegacyCustomerBackup(data)) {
    return {
      kind: 'legacy-customers',
      book: 'customer',
      ...convertLegacyBackup(data.customerAccounts, 'customer', options),
    }
  }
  throw new Error('This file is not a backup of Account Records or of the old supplier or customer apps.')
}

/** The same snapshot with every account in `book`, for a single-book file going into another book. */
export function inBook(snapshot: Snapshot, book: Book): Snapshot {
  return {
    accounts: snapshot.accounts.map(account => account.book === book
      ? account
      : { ...account, book }),
    records: snapshot.records,
  }
}

/**
 * Converts an old app's backup. Dates there are epoch milliseconds of local
 * midnight, so they are read in the time zone of whoever runs this; run it on a
 * device set to the time zone the records were entered in.
 */
export function convertLegacyBackup(accounts: unknown[], book: Book, options: ParseOptions = {}): Pick<ParsedBackup, 'snapshot' | 'warnings'> {
  const now = options.now ?? Date.now()
  const newId = options.newId ?? randomId
  const one = BOOK_INFO[book].one
  const warnings: string[] = []
  const converted: Account[] = []
  const records: LedgerRecord[] = []
  const usedNames = new Set<string>()
  const usedRecordIds = new Set<string>()
  let sequence = 0

  for (const entry of accounts) {
    if (!isObject(entry))
      continue
    const baseName = text(entry.supplierName ?? entry.customerName).trim() || `Unnamed ${one}`
    let name = baseName
    for (let n = 2; usedNames.has(name.toLowerCase()); n++)
      name = `${baseName} (${n})`
    if (name !== baseName)
      warnings.push(`${capitalize(one)} "${baseName}" appears more than once; the copy was renamed "${name}".`)
    usedNames.add(name.toLowerCase())

    const account: Account = {
      id: newId(),
      book,
      name,
      createdAt: now,
      updatedAt: now,
    }
    converted.push(account)

    const items = Array.isArray(entry.items)
      ? entry.items
      : []
    items.forEach((item, index) => {
      if (!isObject(item))
        return
      const where = `${name}, row ${index + 1}`
      let id = text(item.id)
      if (!/^[\w-]{1,64}$/.test(id) || usedRecordIds.has(id))
        id = newId()
      usedRecordIds.add(id)
      records.push({
        id,
        accountId: account.id,
        invoiceDate: legacyDate(item.invoiceDate, `${where}: invoice date`, warnings),
        invoiceNo: text(item.invoiceNo).trim(),
        invoiceAmount: legacyAmount(item.invoiceAmount, `${where}: invoice amount`, warnings),
        chequeDate: legacyDate(item.chequeDate, `${where}: cheque date`, warnings),
        chequeNo: text(item.chequeNo).trim(),
        chequeAmount: legacyAmount(item.chequeAmount, `${where}: cheque amount`, warnings),
        remark: text(item.remark).trim(),
        // Keeps the old row order among records that share a date.
        createdAt: now + sequence++,
        updatedAt: now,
      })
    })
  }

  return {
    snapshot: { accounts: converted, records },
    warnings,
  }
}

function legacyDate(value: unknown, where: string, warnings: string[]): string | null {
  // The old app treated 0 and null alike: no date.
  if (value === null || value === undefined || value === 0 || value === '')
    return null
  if (typeof value === 'number' && Number.isFinite(value))
    return localDateString(new Date(value))
  if (typeof value === 'string') {
    const day = value.slice(0, 10)
    if (isValidDate(day))
      return day
  }
  warnings.push(`${where} "${String(value)}" is not a date and was left empty.`)
  return null
}

function legacyAmount(value: unknown, where: string, warnings: string[]): number {
  if (value === null || value === undefined || value === '')
    return 0
  const amount = typeof value === 'string'
    ? Number(value.replace(/,/g, ''))
    : value
  if (typeof amount === 'number' && Number.isFinite(amount))
    return toCents(amount)
  warnings.push(`${where} "${String(value)}" is not a number and was set to 0.`)
  return 0
}

function text(value: unknown): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number'
      ? String(value)
      : ''
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The first problem that would make the server refuse a snapshot, or null. */
export function checkSnapshot(snapshot: Snapshot): string | null {
  const accountIds = new Set<string>()
  const names = new Set<string>()
  for (const account of snapshot.accounts) {
    if (!isBook(account.book))
      return `Account ${account.id} is in an unknown book.`
    const name = `${account.book}|${account.name.trim().toLowerCase()}`
    if (accountIds.has(account.id))
      return `Two accounts have the id ${account.id}.`
    if (names.has(name))
      return `Two ${BOOK_INFO[account.book].many} are named "${account.name.trim()}".`
    accountIds.add(account.id)
    names.add(name)
  }
  const recordIds = new Set<string>()
  for (const record of snapshot.records) {
    if (recordIds.has(record.id))
      return `Two records have the id ${record.id}.`
    if (!accountIds.has(record.accountId))
      return `Record ${record.id} belongs to an unknown account.`
    recordIds.add(record.id)
  }
  return null
}

export interface BackupSummary {
  accounts: number
  records: number
  /** Accounts and records in each book. */
  books: Record<Book, { accounts: number, records: number }>
  invoiced: number
  paid: number
  firstDate: string | null
  lastDate: string | null
}

export function summarize(snapshot: Snapshot): BackupSummary {
  const books = Object.fromEntries(BOOKS.map(book => [
    book,
    { accounts: 0, records: 0 },
  ])) as BackupSummary['books']
  const bookOf = new Map<string, Book>()
  for (const account of snapshot.accounts) {
    bookOf.set(account.id, account.book)
    books[account.book].accounts++
  }
  let invoiced = 0
  let paid = 0
  let firstDate: string | null = null
  let lastDate: string | null = null
  for (const record of snapshot.records) {
    const book = bookOf.get(record.accountId)
    if (book)
      books[book].records++
    invoiced += record.invoiceAmount
    paid += record.chequeAmount
    for (const date of [record.invoiceDate, record.chequeDate]) {
      if (!date)
        continue
      if (!firstDate || date < firstDate)
        firstDate = date
      if (!lastDate || date > lastDate)
        lastDate = date
    }
  }
  return {
    accounts: snapshot.accounts.length,
    records: snapshot.records.length,
    books,
    invoiced,
    paid,
    firstDate,
    lastDate,
  }
}
