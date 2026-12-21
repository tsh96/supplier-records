import type { Book } from '../shared/books.ts'
import type { Named } from '../shared/names.ts'
import type { Account, AccountsResponse, AccountSummary, ExportPage, LedgerPage, LedgerRecord, LedgerScope, MonthTotals, RecordFields, WriteResult } from '../shared/types.ts'
import { BOOK_INFO } from '../shared/books.ts'
import { nameKey } from '../shared/names.ts'
import { HttpError } from './http.ts'

/**
 * True when D1 failed because a table or column does not exist: the
 * migrations have not been applied to this database yet.
 */
export function isMissingSchema(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (/no such (?:table|column)/i.test(cause.message))
      return true
  }
  return false
}

const ACCOUNT_COLUMNS = 'id, book, name, created_at AS createdAt, updated_at AS updatedAt'

const SUMMARY_COLUMNS = `${ACCOUNT_COLUMNS}, revision, record_count AS recordCount,
  pending_count AS pendingCount, pending_amount AS pendingAmount, oldest_pending AS oldestPending,
  invoiced, invoice_count AS invoiceCount, paid, cheque_count AS chequeCount`

const MONTH_COLUMNS = 'book, month, invoiced, invoice_count AS invoiceCount, paid, cheque_count AS chequeCount'

const RECORD_COLUMNS = `id, account_id AS accountId,
  invoice_date AS invoiceDate, invoice_no AS invoiceNo, invoice_amount AS invoiceAmount,
  cheque_date AS chequeDate, cheque_no AS chequeNo, cheque_amount AS chequeAmount,
  remark, created_at AS createdAt, updated_at AS updatedAt`

/** Every column of the tables an import fills, in one order for copying between them. */
const TABLE_COLUMNS = {
  accounts: `id, book, name, created_at, updated_at, revision, record_count, pending_count, pending_amount,
    oldest_pending, invoiced, invoice_count, paid, cheque_count`,
  records: `id, account_id, book, invoice_date, invoice_no, invoice_amount,
    cheque_date, cheque_no, cheque_amount, remark, created_at, updated_at`,
  account_months: 'account_id, month, book, invoiced, invoice_count, paid, cheque_count',
  months: 'book, month, invoiced, invoice_count, paid, cheque_count',
}

const FIELD_COLUMNS: Record<keyof RecordFields, string> = {
  invoiceDate: 'invoice_date',
  invoiceNo: 'invoice_no',
  invoiceAmount: 'invoice_amount',
  chequeDate: 'cheque_date',
  chequeNo: 'cheque_no',
  chequeAmount: 'cheque_amount',
  remark: 'remark',
}

/**
 * A pending record, in SQL. It must match the condition of the records_pending
 * index in the migration word for word, or SQLite will not use that index.
 */
export const PENDING = `cheque_date IS NULL AND (invoice_amount <> 0 OR trim(invoice_no) <> '')`

const META_REVISION = 'SELECT revision FROM meta WHERE id = 1'

/** The tables an import replaces, in the order they are dropped. */
const STAGED = [
  'records',
  'accounts',
  'account_months',
  'months',
] as const

function noun(book: Book): string {
  return BOOK_INFO[book].one
}

// Reading

export async function listAccounts(db: D1Database, known: number | null): Promise<AccountsResponse> {
  if (known !== null) {
    const meta = await db.prepare(META_REVISION).first<{ revision: number }>()
    if (meta!.revision === known)
      return { revision: known, unchanged: true }
  }
  const [meta, accounts, months] = await db.batch<unknown>([
    db.prepare(META_REVISION),
    db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM accounts ORDER BY book, name COLLATE NOCASE`),
    db.prepare(`SELECT ${MONTH_COLUMNS} FROM months ORDER BY book, month`),
  ])
  return {
    revision: (meta!.results[0] as { revision: number }).revision,
    accounts: accounts!.results as AccountSummary[],
    months: months!.results as MonthTotals[],
  }
}

type Row = LedgerRecord & { _rowid: number }

function stripRowids(rows: Row[]): LedgerRecord[] {
  return rows.map(({ _rowid, ...record }) => record)
}

/**
 * One page of an account's records in a scope. Undated records come first,
 * in insertion order, then dated ones by invoice date; the cursor remembers
 * where the page ended, so pages never overlap or skip.
 */
export async function ledgerPage(db: D1Database, accountId: string, scope: LedgerScope, cursor: string | null, limit = 1000): Promise<LedgerPage> {
  const position = parseCursor(cursor, scope)
  const statements = [
    db.prepare('SELECT revision FROM accounts WHERE id = ?1').bind(accountId),
  ]
  if (position.phase === 'undated')
    statements.push(undatedQuery(db, accountId, scope, position.rowid, limit))
  statements.push(datedQuery(db, accountId, scope, position.phase === 'dated'
    ? position
    : { date: '', rowid: 0 }, limit))
  if (cursor === null) {
    statements.push(db.prepare(`SELECT DISTINCT CAST(substr(month, 1, 4) AS INTEGER) AS year FROM account_months
      WHERE account_id = ?1 AND invoice_count > 0 ORDER BY year DESC`).bind(accountId))
  }
  const results = await db.batch<unknown>(statements)
  const account = results[0]!.results[0] as { revision: number } | undefined
  if (!account)
    throw new HttpError(404, 'Account not found.')

  let rows: Row[]
  let next: string | null
  if (position.phase === 'undated') {
    const undated = results[1]!.results as Row[]
    const dated = results[2]!.results as Row[]
    if (undated.length === limit) {
      rows = undated
      next = `u:${undated.at(-1)!._rowid}`
    }
    else {
      const room = limit - undated.length
      rows = [
        ...undated,
        ...dated.slice(0, room),
      ]
      next = dated.length >= room
        ? datedCursor(dated[room - 1]!)
        : null
    }
  }
  else {
    rows = results[1]!.results as Row[]
    next = rows.length === limit
      ? datedCursor(rows.at(-1)!)
      : null
  }

  const page: LedgerPage = {
    records: stripRowids(rows),
    next,
    revision: account.revision,
  }
  if (cursor === null)
    page.years = (results.at(-1)!.results as { year: number }[]).map(r => r.year)
  return page
}

type Position = { phase: 'undated', rowid: number } | { phase: 'dated', date: string, rowid: number }

function parseCursor(cursor: string | null, scope: LedgerScope): Position {
  if (cursor === null) {
    return scope.kind === 'range' && scope.field === 'invoice'
      ? { phase: 'dated', date: '', rowid: 0 }
      : { phase: 'undated', rowid: 0 }
  }
  const undated = /^u:(\d+)$/.exec(cursor)
  if (undated) {
    return {
      phase: 'undated',
      rowid: Number(undated[1]),
    }
  }
  const dated = /^d:(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(cursor)
  if (dated) {
    return {
      phase: 'dated',
      date: dated[1]!,
      rowid: Number(dated[2]),
    }
  }
  throw new HttpError(400, 'Invalid cursor.')
}

function datedCursor(row: Row): string {
  return `d:${row.invoiceDate}:${row._rowid}`
}

/** Conditions on the cheque date, which no index covers; they filter the rows the index finds. */
function chequeFilter(scope: LedgerScope, params: unknown[]): string {
  if (scope.kind !== 'range' || scope.field !== 'cheque')
    return ''
  let sql = ''
  if (scope.from) {
    params.push(scope.from)
    sql += ` AND cheque_date >= ?${params.length}`
  }
  if (scope.to) {
    params.push(scope.to)
    sql += ` AND cheque_date <= ?${params.length}`
  }
  return sql || ' AND cheque_date IS NOT NULL'
}

function undatedQuery(db: D1Database, accountId: string, scope: LedgerScope, after: number, limit: number): D1PreparedStatement {
  const params: unknown[] = [accountId, after, limit]
  const filter = chequeFilter(scope, params)
  return db.prepare(`SELECT rowid AS _rowid, ${RECORD_COLUMNS} FROM records
    WHERE account_id = ?1 AND invoice_date IS NULL AND rowid > ?2${filter}
    ORDER BY rowid LIMIT ?3`).bind(...params)
}

function datedQuery(db: D1Database, accountId: string, scope: LedgerScope, after: { date: string, rowid: number }, limit: number): D1PreparedStatement {
  const params: unknown[] = [
    accountId,
    after.date,
    after.rowid,
    limit,
  ]
  let low = after.date
  let high = ''
  if (scope.kind === 'year') {
    low = maxString(low, `${scope.year}-01-01`)
    params.push(`${scope.year + 1}-01-01`)
    high = ` AND invoice_date < ?${params.length}`
  }
  if (scope.kind === 'range' && scope.field === 'invoice') {
    if (scope.from)
      low = maxString(low, scope.from)
    if (scope.to) {
      params.push(scope.to)
      high = ` AND invoice_date <= ?${params.length}`
    }
  }
  params.push(low)
  const lowParam = `?${params.length}`
  const filter = chequeFilter(scope, params)
  // The lower bound lets the index start at the cursor; the OR then skips the
  // rows on the cursor's own date that came before it.
  return db.prepare(`SELECT rowid AS _rowid, ${RECORD_COLUMNS} FROM records
    WHERE account_id = ?1 AND invoice_date >= ${lowParam}${high}
      AND (invoice_date > ?2 OR (invoice_date = ?2 AND rowid > ?3))${filter}
    ORDER BY invoice_date, rowid LIMIT ?4`).bind(...params)
}

function maxString(a: string, b: string): string {
  return a > b
    ? a
    : b
}

/** Pending records of each account, oldest invoice first, at most `limit` each. */
export async function pendingRecords(db: D1Database, accountIds: string[], limit: number): Promise<LedgerRecord[]> {
  if (accountIds.length === 0)
    return []
  const statement = db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
    WHERE account_id = ?1 AND ${PENDING} ORDER BY invoice_date LIMIT ?2`)
  const results = await db.batch<LedgerRecord>(accountIds.map(id => statement.bind(id, limit)))
  return results.flatMap(result => result.results)
}

/** Pending records of a book whose account name, invoice number or remark contains `query`, ignoring case. */
export async function searchPending(db: D1Database, book: Book, query: string, limit: number): Promise<{ records: LedgerRecord[], truncated: boolean }> {
  // The + keeps SQLite from reading the whole book through the book index:
  // reading only the pending rows is far less.
  const { results } = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
    WHERE +book = ?3 AND ${PENDING} AND (
      account_id IN (SELECT id FROM accounts WHERE book = ?3 AND instr(lower(name), ?1) > 0)
      OR instr(lower(invoice_no), ?1) > 0
      OR instr(lower(remark), ?1) > 0
    )
    LIMIT ?2`).bind(query.toLowerCase(), limit + 1, book).all<LedgerRecord>()
  return {
    records: results.slice(0, limit),
    truncated: results.length > limit,
  }
}

/** The newest invoices of a book by invoice date; creation order breaks ties. */
export async function latestInvoices(db: D1Database, book: Book, limit: number): Promise<LedgerRecord[]> {
  const { results } = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
    WHERE book = ?1 AND invoice_date IS NOT NULL ORDER BY invoice_date DESC, created_at DESC LIMIT ?2`).bind(book, limit).all<LedgerRecord>()
  return results
}

export interface StatsRow { accountId: string, amount: number, count: number }

/** Invoiced or paid totals per account of a book over the months `from`–`to`, `YYYY-MM`. */
export async function periodTotals(db: D1Database, book: Book, metric: 'invoiced' | 'paid', from: string, to: string): Promise<StatsRow[]> {
  const [amount, count] = metric === 'invoiced'
    ? ['invoiced', 'invoice_count']
    : ['paid', 'cheque_count']
  const { results } = await db.prepare(`SELECT account_id AS accountId, SUM(${amount}) AS amount, SUM(${count}) AS count
    FROM account_months WHERE book = ?1 AND month >= ?2 AND month <= ?3
    GROUP BY account_id HAVING SUM(${amount}) <> 0`).bind(book, from, to).all<StatsRow>()
  return results
}

/** Every record in pages, in storage order; the first page also has every account. */
export async function exportPage(db: D1Database, after: number, limit: number): Promise<ExportPage> {
  const statements = [
    db.prepare(META_REVISION),
    db.prepare(`SELECT rowid AS _rowid, ${RECORD_COLUMNS} FROM records WHERE rowid > ?1 ORDER BY rowid LIMIT ?2`).bind(after, limit),
  ]
  if (after === 0) {
    statements.push(
      db.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY book, name COLLATE NOCASE`),
      db.prepare('SELECT COUNT(*) AS total FROM records'),
    )
  }
  const results = await db.batch<unknown>(statements)
  const rows = results[1]!.results as Row[]
  const page: ExportPage = {
    revision: (results[0]!.results[0] as { revision: number }).revision,
    records: stripRowids(rows),
    next: rows.length === limit
      ? rows.at(-1)!._rowid
      : null,
  }
  if (after === 0) {
    page.accounts = results[2]!.results as Account[]
    page.total = (results[3]!.results[0] as { total: number }).total
  }
  return page
}

// Writing. Every write runs in one batch, which D1 runs as a transaction,
// between reads of the revisions before and after it, so a client can tell
// whether anything else changed in between.

interface Framed {
  results: D1Result[]
  result: WriteResult
}

/**
 * Runs a write to one account. `book` is the account's book when the caller
 * knows it; otherwise it is read from the account after the write.
 */
async function framed(db: D1Database, accountId: string, book: Book | null, statements: D1PreparedStatement[], monthKeys: string[] | null): Promise<Framed> {
  const monthBook = '(coalesce(?1, (SELECT book FROM accounts WHERE id = ?2)))'
  const all = await db.batch<unknown>([
    db.prepare(`SELECT (${META_REVISION}) AS meta, (SELECT revision FROM accounts WHERE id = ?1) AS account`).bind(accountId),
    ...statements,
    db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM accounts WHERE id = ?1`).bind(accountId),
    db.prepare(META_REVISION),
    monthKeys === null
      ? db.prepare(`SELECT ${MONTH_COLUMNS} FROM months WHERE book = ${monthBook} ORDER BY month`).bind(book, accountId)
      : db.prepare(`SELECT ${MONTH_COLUMNS} FROM months WHERE book = ${monthBook} AND month IN (SELECT value FROM json_each(?3))`)
          .bind(book, accountId, JSON.stringify(monthKeys)),
  ])
  const before = all[0]!.results[0] as { meta: number, account: number | null }
  const after = all.at(-2)!.results[0] as { revision: number }
  const account = (all.at(-3)!.results[0] as AccountSummary | undefined) ?? null
  return {
    results: all.slice(1, -3),
    result: {
      revision: { before: before.meta, after: after.revision },
      account,
      accountRevision: before.account,
      months: { book: book ?? account?.book ?? null, keys: monthKeys, rows: all.at(-1)!.results as MonthTotals[] },
    },
  }
}

/** The answer to a retried write that already went through: the caller cannot follow it and reloads. */
async function retried(db: D1Database, account: AccountSummary | null, record?: LedgerRecord): Promise<WriteResult> {
  const meta = await db.prepare(META_REVISION).first<{ revision: number }>()
  return {
    revision: { before: -1, after: meta!.revision },
    account,
    accountRevision: null,
    months: { book: null, keys: [], rows: [] },
    record,
  }
}

async function summary(db: D1Database, id: string): Promise<AccountSummary | null> {
  return db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM accounts WHERE id = ?1`).bind(id).first<AccountSummary>()
}

/**
 * The name of another account in `book` that `name` would repeat, whatever
 * the case, spacing and punctuation; null when it is free.
 */
export async function nameInUse(db: D1Database, book: Book, name: string, except: string[]): Promise<string | null> {
  const key = nameKey(name)
  const { results } = await db.prepare('SELECT id, name FROM accounts WHERE book = ?1').bind(book).all<Named>()
  return results.find(account => !except.includes(account.id) && nameKey(account.name) === key)?.name ?? null
}

function nameTaken(book: Book, existing: string): HttpError {
  return new HttpError(409, `A ${noun(book)} named "${existing}" already exists.`)
}

export async function createAccount(db: D1Database, input: { id: string, book: Book, name: string }): Promise<WriteResult> {
  const now = Date.now()
  // The account itself, if this is a retry, is told apart by its id below.
  const existing = await nameInUse(db, input.book, input.name, [input.id])
  if (existing)
    throw nameTaken(input.book, existing)
  try {
    const { result } = await framed(db, input.id, input.book, [
      db.prepare('INSERT INTO accounts (id, book, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)').bind(input.id, input.book, input.name, now),
    ], [])
    return result
  }
  catch (error) {
    if (!isUnique(error))
      throw error
    // A retried request for an account that already went through.
    const existing = await summary(db, input.id)
    if (existing && existing.book === input.book && existing.name === input.name)
      return retried(db, existing)
    if (existing)
      throw new HttpError(409, 'An account with this id already exists.')
    throw new HttpError(409, `A ${noun(input.book)} named "${input.name}" already exists.`)
  }
}

/**
 * Keeps `oldName` as another name of the account, so the assistant still
 * finds it by the name on older paper, and drops the other name `newName`
 * if it had it, as that is its own name now.
 */
function keepOldName(db: D1Database, id: string, oldName: string, newName: string, source: 'rename' | 'merge', now: number): D1PreparedStatement[] {
  const oldKey = nameKey(oldName)
  const newKey = nameKey(newName)
  const statements = [
    db.prepare('DELETE FROM account_aliases WHERE account_id = ?1 AND alias_key = ?2').bind(id, newKey),
  ]
  if (oldKey !== newKey) {
    statements.push(db.prepare(`INSERT OR IGNORE INTO account_aliases (id, account_id, alias, alias_key, source, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6)`).bind(crypto.randomUUID(), id, oldName, oldKey, source, now))
  }
  return statements
}

export async function renameAccount(db: D1Database, id: string, name: string): Promise<WriteResult> {
  const account = await db.prepare('SELECT book, name FROM accounts WHERE id = ?1').bind(id).first<{ book: Book, name: string }>()
  if (!account)
    throw new HttpError(404, 'Account not found.')
  const existing = await nameInUse(db, account.book, name, [id])
  if (existing)
    throw nameTaken(account.book, existing)
  const now = Date.now()
  let result: WriteResult
  try {
    ({ result } = await framed(db, id, account.book, [
      db.prepare('UPDATE accounts SET name = ?1, updated_at = ?2 WHERE id = ?3').bind(name, now, id),
      ...(account.name === name
        ? []
        : keepOldName(db, id, account.name, name, 'rename', now)),
    ], []))
  }
  catch (error) {
    if (!isUnique(error))
      throw error
    throw nameTaken(account.book, name)
  }
  if (!result.account)
    throw new HttpError(404, 'Account not found.')
  return result
}

export async function deleteAccount(db: D1Database, id: string): Promise<WriteResult> {
  const account = await db.prepare('SELECT book FROM accounts WHERE id = ?1').bind(id).first<{ book: Book }>()
  // Already gone, perhaps by an earlier try of this same request.
  if (!account)
    return retried(db, null)
  // The delete trigger removes the records and takes the account out of the month totals.
  const { result } = await framed(db, id, account.book, [
    db.prepare('DELETE FROM accounts WHERE id = ?1').bind(id),
    db.prepare('DELETE FROM account_aliases WHERE account_id = ?1').bind(id),
  ], null)
  return result
}

const MOVED_TOTALS = [
  'record_count',
  'pending_count',
  'pending_amount',
  'invoiced',
  'invoice_count',
  'paid',
  'cheque_count',
]

// Every statement that changes `fromId` waits for `intoId` to be there when
// the batch runs, as another device may delete it after mergeAccounts has checked.
const INTO_EXISTS = 'EXISTS (SELECT 1 FROM accounts WHERE id = ?2)'

/**
 * Puts every record of account `fromId` into account `intoId` of the same
 * book and deletes `fromId`; `intoId` then takes `name`, when given. Totals
 * move in a few statements, however many records there are.
 */
export async function mergeAccounts(db: D1Database, fromId: string, intoId: string, name: string | null): Promise<WriteResult> {
  if (fromId === intoId)
    throw new HttpError(400, 'An account cannot be merged with itself.')
  const { results } = await db.prepare('SELECT id, book, name FROM accounts WHERE id IN (?1, ?2)')
    .bind(fromId, intoId)
    .all<Named & { book: Book }>()
  const from = results.find(account => account.id === fromId)
  const into = results.find(account => account.id === intoId)
  if (!into)
    throw new HttpError(404, 'The account to merge into no longer exists.')
  // Already merged, perhaps by an earlier try of this same request.
  if (!from)
    return retried(db, await summary(db, intoId))
  if (from.book !== into.book)
    throw new HttpError(400, 'Only accounts of the same book can be merged.')
  const rename = name !== null && name !== into.name
  if (rename) {
    const existing = await nameInUse(db, into.book, name, [fromId, intoId])
    if (existing)
      throw nameTaken(into.book, existing)
  }

  const now = Date.now()
  const statements = [
    db.prepare(`UPDATE meta SET merge_from = ?1, merge_into = ?2 WHERE id = 1 AND ${INTO_EXISTS}`).bind(fromId, intoId),
    db.prepare(`INSERT INTO account_months (account_id, month, book, invoiced, invoice_count, paid, cheque_count)
      SELECT ?2, month, book, invoiced, invoice_count, paid, cheque_count FROM account_months WHERE account_id = ?1 AND ${INTO_EXISTS}
      ON CONFLICT (account_id, month) DO UPDATE SET invoiced = invoiced + excluded.invoiced,
        invoice_count = invoice_count + excluded.invoice_count, paid = paid + excluded.paid,
        cheque_count = cheque_count + excluded.cheque_count`).bind(fromId, intoId),
    db.prepare(`DELETE FROM account_months WHERE account_id = ?1 AND ${INTO_EXISTS}`).bind(fromId, intoId),
    db.prepare(`UPDATE accounts SET
      ${MOVED_TOTALS.map(column => `${column} = accounts.${column} + f.${column}`).join(',\n      ')},
      oldest_pending = CASE WHEN f.oldest_pending IS NOT NULL
        AND (accounts.oldest_pending IS NULL OR f.oldest_pending < accounts.oldest_pending)
        THEN f.oldest_pending ELSE accounts.oldest_pending END,
      updated_at = ?3
    FROM (SELECT * FROM accounts WHERE id = ?1) AS f
    WHERE accounts.id = ?2`).bind(fromId, intoId, now),
    db.prepare(`UPDATE records SET account_id = ?2 WHERE account_id = ?1 AND ${INTO_EXISTS}`).bind(fromId, intoId),
    // The names of the account merged away find the one kept from now on.
    db.prepare(`UPDATE OR IGNORE account_aliases SET account_id = ?2 WHERE account_id = ?1 AND ${INTO_EXISTS}`).bind(fromId, intoId),
    db.prepare(`DELETE FROM account_aliases WHERE account_id = ?1 AND ${INTO_EXISTS}`).bind(fromId, intoId),
    db.prepare('UPDATE meta SET merge_from = NULL, merge_into = NULL WHERE id = 1'),
    // Its records and months are with the other account now, so the delete trigger finds nothing to take.
    db.prepare(`DELETE FROM accounts WHERE id = ?1 AND ${INTO_EXISTS}`).bind(fromId, intoId),
  ]
  // After the delete, so the name of the account merged away is free to take.
  if (rename)
    statements.push(db.prepare('UPDATE accounts SET name = ?1, updated_at = ?2 WHERE id = ?3').bind(name, now, intoId))
  const kept = rename
    ? name
    : into.name
  statements.push(...keepOldName(db, intoId, from.name, kept, 'merge', now))
  if (rename)
    statements.push(...keepOldName(db, intoId, into.name, kept, 'merge', now))
  statements.push(db.prepare(`UPDATE accounts SET revision = (${META_REVISION}) WHERE id = ?1`).bind(intoId))
  try {
    const { result } = await framed(db, intoId, into.book, statements, [])
    if (!result.account)
      throw new HttpError(404, 'The account to merge into no longer exists.')
    return result
  }
  catch (error) {
    if (isUnique(error) && rename)
      throw nameTaken(into.book, name)
    throw error
  }
}

/** Months, `YYYY-MM`, whose totals a record counts in. */
function recordMonths(record: { invoiceDate: string | null, chequeDate: string | null }): string[] {
  const keys: string[] = []
  for (const date of [record.invoiceDate, record.chequeDate]) {
    const key = date?.slice(0, 7)
    if (key && !keys.includes(key))
      keys.push(key)
  }
  return keys
}

export async function createRecord(db: D1Database, input: Omit<LedgerRecord, 'createdAt' | 'updatedAt'>): Promise<WriteResult> {
  const now = Date.now()
  const record: LedgerRecord = { ...input, createdAt: now, updatedAt: now }
  // Only inserts when the account exists, taking its book; ON CONFLICT makes a retried create harmless.
  const { results, result } = await framed(db, record.accountId, null, [
    db.prepare(`INSERT INTO records (${TABLE_COLUMNS.records})
      SELECT ?1, ?2, book, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 FROM accounts WHERE id = ?2
      ON CONFLICT (id) DO NOTHING RETURNING ${RECORD_COLUMNS}`).bind(
      record.id,
      record.accountId,
      record.invoiceDate,
      record.invoiceNo,
      record.invoiceAmount,
      record.chequeDate,
      record.chequeNo,
      record.chequeAmount,
      record.remark,
      record.createdAt,
      record.updatedAt,
    ),
  ], recordMonths(record))
  const inserted = results[0]!.results[0] as LedgerRecord | undefined
  if (inserted)
    return { ...result, record: inserted }
  if (!result.account)
    throw new HttpError(404, 'Account not found.')
  const existing = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records WHERE id = ?1`).bind(record.id).first<LedgerRecord>()
  if (!existing || existing.accountId !== record.accountId)
    throw new HttpError(409, 'A record with this id already exists.')
  return retried(db, result.account, existing)
}

interface StoredDates { accountId: string, book: Book, invoiceDate: string | null, chequeDate: string | null }

async function storedDates(db: D1Database, id: string): Promise<StoredDates | null> {
  return db.prepare('SELECT account_id AS accountId, book, invoice_date AS invoiceDate, cheque_date AS chequeDate FROM records WHERE id = ?1')
    .bind(id)
    .first<StoredDates>()
}

export async function updateRecord(db: D1Database, id: string, patch: Partial<RecordFields>): Promise<WriteResult> {
  const old = await storedDates(db, id)
  if (!old)
    throw new HttpError(404, 'Record not found.')
  const next = {
    invoiceDate: patch.invoiceDate !== undefined
      ? patch.invoiceDate
      : old.invoiceDate,
    chequeDate: patch.chequeDate !== undefined
      ? patch.chequeDate
      : old.chequeDate,
  }
  // If another write moved the record's dates after the read above, the
  // revisions this returns show it and the client reloads.
  const months = [
    ...new Set([
      ...recordMonths(old),
      ...recordMonths(next),
    ]),
  ]
  const entries = Object.entries(patch) as [keyof RecordFields, unknown][]
  const assignments = entries.map(([key], index) => `${FIELD_COLUMNS[key]} = ?${index + 1}`)
  const { results, result } = await framed(db, old.accountId, old.book, [
    db.prepare(`UPDATE records SET ${assignments.join(', ')}, updated_at = ?${entries.length + 1}
      WHERE id = ?${entries.length + 2} RETURNING ${RECORD_COLUMNS}`)
      .bind(...entries.map(([, value]) => value), Date.now(), id),
  ], months)
  const record = results[0]!.results[0] as LedgerRecord | undefined
  if (!record)
    throw new HttpError(404, 'Record not found.')
  return { ...result, record }
}

export async function deleteRecord(db: D1Database, id: string): Promise<WriteResult> {
  const old = await storedDates(db, id)
  // Already gone, perhaps by an earlier try of this same request.
  if (!old)
    return retried(db, null)
  const { result } = await framed(db, old.accountId, old.book, [
    db.prepare('DELETE FROM records WHERE id = ?1').bind(id),
  ], recordMonths(old))
  return result
}

function isUnique(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}

// Import. The data goes into staging copies of the tables, built from the
// live schema, in chunks small enough for D1's limits. Commit then puts it in
// with one transaction, so a failed import changes nothing: a full import
// swaps the copies in for the live tables, and a single-book import replaces
// that book's rows and leaves the other books alone.

export interface SchemaRow { type: 'table' | 'index' | 'trigger', name: string, tbl_name: string, sql: string }

export async function liveSchema(db: D1Database): Promise<SchemaRow[]> {
  const { results } = await db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
    WHERE tbl_name IN (${STAGED.map(t => `'${t}'`).join(', ')}) AND sql IS NOT NULL
    ORDER BY type = 'table' DESC, name`).all<SchemaRow>()
  return results
}

/** CREATE statements for the staging copy of the live tables and their indexes. */
export function stagingSchema(schema: SchemaRow[]): string[] {
  const statements: string[] = []
  for (const row of schema) {
    if (row.type === 'table') {
      const match = /^CREATE TABLE\s+(?:"\w+"|\w+)\s*\(/i.exec(row.sql)
      if (!match)
        throw new Error(`Cannot stage table ${row.name}.`)
      statements.push(`CREATE TABLE import_${row.tbl_name} (${row.sql.slice(match[0].length)}`)
    }
    else if (row.type === 'index') {
      const match = /^CREATE (UNIQUE )?INDEX\s+(?:"(\w+)"|(\w+))\s+ON\s+(?:"\w+"|\w+)\s*\(/i.exec(row.sql)
      const name = match?.[2] ?? match?.[3] ?? ''
      const suffix = /__([ab])$/.exec(name)?.[1]
      if (!match || !suffix)
        throw new Error(`Cannot stage index ${row.name}: its name must end in __a or __b.`)
      const staged = `${name.slice(0, -1)}${suffix === 'a'
        ? 'b'
        : 'a'}`
      statements.push(`CREATE ${match[1] ?? ''}INDEX ${staged} ON import_${row.tbl_name} (${row.sql.slice(match[0].length)}`)
    }
  }
  return statements
}

/** Starts an import that replaces `book`, or every book when it is null. */
export async function startImport(db: D1Database, book: Book | null): Promise<string> {
  const id = crypto.randomUUID()
  const schema = await liveSchema(db)
  await db.batch([
    ...STAGED.map(table => db.prepare(`DROP TABLE IF EXISTS import_${table}`)),
    ...stagingSchema(schema).map(sql => db.prepare(sql)),
    db.prepare('UPDATE meta SET import_id = ?1, import_book = ?2, import_seq = 0, import_token = NULL, import_mark = 0 WHERE id = 1').bind(id, book),
  ])
  return id
}

interface ImportState { id: string | null, book: Book | null, seq: number }

async function importState(db: D1Database, id: string): Promise<ImportState> {
  const meta = await db.prepare('SELECT import_id AS id, import_book AS book, import_seq AS seq FROM meta WHERE id = 1').first<ImportState>()
  if (meta!.id !== id)
    throw new HttpError(409, 'This import is no longer running. Start it again.')
  return meta!
}

async function chunkState(db: D1Database, id: string, seq: number): Promise<{ book: Book | null, apply: boolean }> {
  const meta = await importState(db, id)
  if (seq <= meta.seq)
    return { book: meta.book, apply: false }
  if (seq !== meta.seq + 1)
    throw new HttpError(409, 'A part of this import went missing. Start it again.')
  return { book: meta.book, apply: true }
}

/** True for the request that claimed the chunk; the claim token is bound as ?1. */
const CLAIMED = 'EXISTS (SELECT 1 FROM meta WHERE id = 1 AND import_token = ?1)'

/**
 * Runs a chunk's statements only if this request is the one that claims the
 * chunk, so a retry racing the original changes nothing.
 */
async function applyChunk(db: D1Database, id: string, seq: number, statements: (token: string) => D1PreparedStatement[]): Promise<void> {
  const token = crypto.randomUUID()
  const results = await db.batch<unknown>([
    db.prepare(`UPDATE meta SET import_seq = ?2, import_token = ?3,
      import_mark = (SELECT coalesce(max(rowid), 0) FROM import_records)
      WHERE id = 1 AND import_id = ?1 AND import_seq = ?2 - 1`).bind(id, seq, token),
    ...statements(token),
    db.prepare('SELECT import_id = ?1 AS current, import_seq AS seq FROM meta WHERE id = 1').bind(id),
  ])
  const state = results.at(-1)!.results[0] as { current: number | null, seq: number }
  if (!state.current || state.seq < seq)
    throw new HttpError(409, 'This import is no longer running. Start it again.')
}

/** Splits items into JSON arrays of at most `maxBytes`, under D1's 2 MB limit for one value. */
function jsonChunks(items: unknown[], maxBytes = 1_000_000): string[] {
  const chunks: string[] = []
  let current: string[] = []
  let size = 2
  for (const item of items) {
    const text = JSON.stringify(item)
    if (current.length && size + text.length + 1 > maxBytes) {
      chunks.push(`[${current.join(',')}]`)
      current = []
      size = 2
    }
    current.push(text)
    size += text.length + 1
  }
  if (current.length)
    chunks.push(`[${current.join(',')}]`)
  return chunks
}

export async function importAccounts(db: D1Database, id: string, seq: number, accounts: Account[]): Promise<void> {
  const state = await chunkState(db, id, seq)
  if (!state.apply)
    return
  const ids = new Set<string>()
  for (const account of accounts) {
    if (ids.has(account.id))
      throw new HttpError(400, `Duplicate account id ${account.id}.`)
    if (state.book && account.book !== state.book)
      throw new HttpError(400, `Account ${account.id} is not in the book being imported.`)
    ids.add(account.id)
  }
  try {
    await applyChunk(db, id, seq, token => jsonChunks(accounts).map(json =>
      db.prepare(`INSERT INTO import_accounts (id, book, name, created_at, updated_at)
        SELECT value ->> '$.id', value ->> '$.book', value ->> '$.name', value ->> '$.createdAt', value ->> '$.updatedAt'
        FROM json_each(?2) WHERE ${CLAIMED}`).bind(token, json),
    ))
  }
  catch (error) {
    if (error instanceof Error && error.message.includes('import_accounts.book, import_accounts.name'))
      throw new HttpError(400, 'Two accounts in the same book have the same name.')
    if (isUnique(error))
      throw new HttpError(400, 'Two accounts in the file have the same id.')
    throw error
  }
}

export async function importRecords(db: D1Database, id: string, seq: number, records: LedgerRecord[]): Promise<void> {
  const state = await chunkState(db, id, seq)
  if (!state.apply)
    return
  const ids = new Set<string>()
  for (const record of records) {
    if (ids.has(record.id))
      throw new HttpError(400, `Duplicate record id ${record.id}.`)
    ids.add(record.id)
  }
  const chunks = jsonChunks(records)
  const checks = await db.batch<{ id: string }>(chunks.flatMap(json => [
    db.prepare(`SELECT value ->> '$.id' AS id FROM json_each(?1)
      WHERE value ->> '$.accountId' NOT IN (SELECT id FROM import_accounts) LIMIT 1`).bind(json),
    db.prepare(`SELECT id FROM import_records WHERE id IN (SELECT value ->> '$.id' FROM json_each(?1)) LIMIT 1`).bind(json),
  ]))
  for (let i = 0; i < checks.length; i += 2) {
    const orphan = checks[i]!.results[0]
    if (orphan)
      throw new HttpError(400, `Record ${orphan.id} belongs to an unknown account.`)
    const duplicate = checks[i + 1]!.results[0]
    if (duplicate)
      throw new HttpError(400, `Duplicate record id ${duplicate.id}.`)
  }
  await applyChunk(db, id, seq, token => [
    ...chunks.map(json => db.prepare(`INSERT INTO import_records (${TABLE_COLUMNS.records})
      SELECT value ->> '$.id', value ->> '$.accountId',
        (SELECT book FROM import_accounts WHERE id = value ->> '$.accountId'),
        value ->> '$.invoiceDate', value ->> '$.invoiceNo', value ->> '$.invoiceAmount',
        value ->> '$.chequeDate', value ->> '$.chequeNo', value ->> '$.chequeAmount',
        value ->> '$.remark', value ->> '$.createdAt', value ->> '$.updatedAt'
      FROM json_each(?2) WHERE ${CLAIMED}`).bind(token, json)),
    ...summaryStatements('import_', `rowid > (SELECT import_mark FROM meta WHERE id = 1) AND ${CLAIMED}`)
      .map(sql => db.prepare(sql).bind(token)),
  ])
}

/**
 * Adds the records matching `filter` to the totals in the tables named with
 * `prefix`, as the triggers do one record at a time. A test checks the two agree.
 */
export function summaryStatements(prefix: string, filter: string): string[] {
  const records = `${prefix}records`
  const months = (date: string, amountOf: string, amount: string, count: string): string[] => [
    `INSERT INTO ${prefix}account_months (account_id, month, book, ${amount}, ${count})
      SELECT account_id, substr(${date}, 1, 7), book, SUM(${amountOf}), COUNT(*)
      FROM ${records} WHERE ${filter} AND ${date} IS NOT NULL GROUP BY 1, 2, 3
      ON CONFLICT (account_id, month) DO UPDATE SET ${amount} = ${amount} + excluded.${amount}, ${count} = ${count} + excluded.${count}`,
    `INSERT INTO ${prefix}months (book, month, ${amount}, ${count})
      SELECT book, substr(${date}, 1, 7), SUM(${amountOf}), COUNT(*)
      FROM ${records} WHERE ${filter} AND ${date} IS NOT NULL GROUP BY 1, 2
      ON CONFLICT (book, month) DO UPDATE SET ${amount} = ${amount} + excluded.${amount}, ${count} = ${count} + excluded.${count}`,
  ]
  return [
    ...months('invoice_date', 'invoice_amount', 'invoiced', 'invoice_count'),
    ...months('cheque_date', 'cheque_amount', 'paid', 'cheque_count'),
    `UPDATE ${prefix}accounts SET
      record_count = record_count + c.add_records,
      invoiced = invoiced + c.add_invoiced,
      invoice_count = invoice_count + c.add_invoices,
      paid = paid + c.add_paid,
      cheque_count = cheque_count + c.add_cheques,
      pending_count = pending_count + c.add_pending,
      pending_amount = pending_amount + c.add_pending_amount,
      oldest_pending = CASE WHEN c.oldest IS NOT NULL AND (oldest_pending IS NULL OR c.oldest < oldest_pending)
        THEN c.oldest ELSE oldest_pending END
    FROM (
      SELECT account_id,
        COUNT(*) AS add_records,
        SUM(CASE WHEN invoice_date IS NULL THEN 0 ELSE invoice_amount END) AS add_invoiced,
        COUNT(invoice_date) AS add_invoices,
        SUM(CASE WHEN cheque_date IS NULL THEN 0 ELSE cheque_amount END) AS add_paid,
        COUNT(cheque_date) AS add_cheques,
        SUM(${PENDING}) AS add_pending,
        SUM(CASE WHEN ${PENDING} THEN invoice_amount ELSE 0 END) AS add_pending_amount,
        MIN(CASE WHEN ${PENDING} THEN invoice_date END) AS oldest
      FROM ${records} WHERE ${filter} GROUP BY account_id
    ) AS c
    WHERE ${prefix}accounts.id = c.account_id`,
  ]
}

export async function commitImport(db: D1Database, id: string, expected: { accounts: number, records: number }): Promise<void> {
  const { book } = await importState(db, id)
  const counts = await db.prepare(`SELECT (SELECT COUNT(*) FROM import_accounts) AS accounts,
    (SELECT COUNT(*) FROM import_records) AS records,
    (SELECT coalesce(SUM(record_count), 0) FROM import_accounts) AS counted`).first<{ accounts: number, records: number, counted: number }>()
  if (counts!.accounts !== expected.accounts || counts!.records !== expected.records || counts!.counted !== counts!.records)
    throw new HttpError(400, 'The import is incomplete; nothing was changed. Start it again.')
  const finish = [
    db.prepare(`UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)),
      import_id = NULL, import_book = NULL, import_seq = 0, import_token = NULL, import_mark = 0 WHERE id = 1`),
  ]
  if (book === null) {
    // Dropping the live tables drops their triggers; they are put back from their stored definitions.
    const triggers = (await liveSchema(db)).filter(row => row.type === 'trigger')
    await db.batch([
      ...STAGED.map(table => db.prepare(`DROP TABLE ${table}`)),
      ...STAGED.map(table => db.prepare(`ALTER TABLE import_${table} RENAME TO ${table}`)),
      ...triggers.map(row => db.prepare(row.sql)),
      ...finish,
      db.prepare(`UPDATE accounts SET revision = (${META_REVISION})`),
    ])
    return
  }
  try {
    await db.batch([
      // The delete trigger takes each account's records and totals with it.
      db.prepare('DELETE FROM accounts WHERE book = ?1').bind(book),
      db.prepare('DELETE FROM records WHERE book = ?1').bind(book),
      db.prepare('DELETE FROM months WHERE book = ?1').bind(book),
      // Records go in before their accounts, so their insert trigger leaves the
      // totals alone: the staged totals come in whole after them.
      ...STAGED.map(table => db.prepare(`INSERT INTO ${table} (${TABLE_COLUMNS[table]}) SELECT ${TABLE_COLUMNS[table]} FROM import_${table}`)),
      ...STAGED.map(table => db.prepare(`DROP TABLE import_${table}`)),
      ...finish,
      db.prepare(`UPDATE accounts SET revision = (${META_REVISION}) WHERE book = ?1`).bind(book),
    ])
  }
  catch (error) {
    if (isUnique(error))
      throw new HttpError(409, 'Some accounts or records in the file have the same ids as ones in another book; nothing was changed.')
    throw error
  }
}

export async function abortImport(db: D1Database, id: string): Promise<void> {
  const meta = await db.prepare('SELECT import_id AS id FROM meta WHERE id = 1').first<{ id: string | null }>()
  if (meta!.id !== id)
    return
  await db.batch([
    ...STAGED.map(table => db.prepare(`DROP TABLE IF EXISTS import_${table}`)),
    db.prepare('UPDATE meta SET import_id = NULL, import_book = NULL, import_seq = 0, import_token = NULL, import_mark = 0 WHERE id = 1'),
  ])
}
