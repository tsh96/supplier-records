import type { Book } from './books.ts'

/** An account in a book: a supplier, or a customer. Names are unique within a book, ignoring case. */
export interface Account {
  id: string
  book: Book
  name: string
  createdAt: number
  updatedAt: number
}

/** The editable part of a ledger record: one invoice and the cheque that pays it. */
export interface RecordFields {
  /** Calendar date, `YYYY-MM-DD`, or null when not entered yet. */
  invoiceDate: string | null
  invoiceNo: string
  /** Integer cents. */
  invoiceAmount: number
  chequeDate: string | null
  chequeNo: string
  /** Integer cents. */
  chequeAmount: number
  remark: string
}

export interface LedgerRecord extends RecordFields {
  id: string
  accountId: string
  createdAt: number
  updatedAt: number
}

export interface Snapshot {
  accounts: Account[]
  records: LedgerRecord[]
}

/**
 * An account with the totals the database keeps for it. Invoice totals count
 * records with an invoice date, cheque totals records with a cheque date.
 */
export interface AccountSummary extends Account {
  /** Changes whenever the account or any of its records changes. */
  revision: number
  recordCount: number
  pendingCount: number
  pendingAmount: number
  /** Invoice date of the oldest dated pending record. */
  oldestPending: string | null
  invoiced: number
  invoiceCount: number
  paid: number
  chequeCount: number
}

/** Totals for one calendar month, `YYYY-MM`, across the accounts of a book. */
export interface MonthTotals {
  book: Book
  month: string
  invoiced: number
  invoiceCount: number
  paid: number
  chequeCount: number
}

/** `GET /api/accounts`, every book; `unchanged` when the caller already has this revision. */
export type AccountsResponse
  = | { revision: number, unchanged: true }
    | { revision: number, unchanged?: false, accounts: AccountSummary[], months: MonthTotals[] }

/** What every write returns, so a client can follow along without reloading. */
export interface WriteResult {
  /**
   * The database revision before and after this write. `before` is -1 when the
   * write was a retry of one already applied, which a client cannot follow.
   */
  revision: { before: number, after: number }
  /** The account written to, after the write; null once it is deleted. */
  account: AccountSummary | null
  /** That account's revision before the write. */
  accountRevision: number | null
  /**
   * Month totals of `book` the write touched: `keys` lists them, a key missing
   * from `rows` has no totals left. Null `keys` means `rows` is every month of the book.
   */
  months: { book: Book | null, keys: string[] | null, rows: MonthTotals[] }
  record?: LedgerRecord
}

/** One page of `GET /api/export`. */
export interface ExportPage {
  /** The database revision this page was read at. */
  revision: number
  records: LedgerRecord[]
  /** Pass back as `after` for the next page; null on the last one. */
  next: number | null
  /** On the first page only. */
  accounts?: Account[]
  total?: number
}

/** Which records of an account a ledger loads. */
export type LedgerScope
  = | { kind: 'all' }
  /** One invoice year; records without an invoice date are in every year. */
    | { kind: 'year', year: number }
    | { kind: 'range', field: 'invoice' | 'cheque', from: string | null, to: string | null }

/** One page of `GET /api/accounts/:id/records`. */
export interface LedgerPage {
  records: LedgerRecord[]
  /** Pass back as `cursor` for the next page; null on the last one. */
  next: string | null
  /** The account's revision when this page was read. */
  revision: number
  /** Invoice years with records, newest first; on the first page only. */
  years?: number[]
}

/** The JSON file written by "Download backup": every book. */
export interface BackupFile extends Snapshot {
  format: 'account-records'
  version: 3
  exportedAt: string
}

export const RECORD_FIELD_KEYS = [
  'invoiceDate',
  'invoiceNo',
  'invoiceAmount',
  'chequeDate',
  'chequeNo',
  'chequeAmount',
  'remark',
] as const satisfies readonly (keyof RecordFields)[]

export function emptyRecordFields(): RecordFields {
  return {
    invoiceDate: null,
    invoiceNo: '',
    invoiceAmount: 0,
    chequeDate: null,
    chequeNo: '',
    chequeAmount: 0,
    remark: '',
  }
}

/** A record counts as paid once its cheque date is entered. */
export function isPaid(record: RecordFields): boolean {
  return record.chequeDate !== null
}

/** Unpaid and not an empty placeholder row. */
export function isPending(record: RecordFields): boolean {
  return !isPaid(record) && (record.invoiceAmount !== 0 || record.invoiceNo.trim() !== '')
}
