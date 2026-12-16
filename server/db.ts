import type { ExportPage, LedgerPage, LedgerRecord, LedgerScope, MonthTotals, RecordFields, Supplier, SuppliersResponse, SupplierSummary, WriteResult } from '../shared/types.ts'
import { HttpError } from './http.ts'

const SUPPLIER_COLUMNS = 'id, name, created_at AS createdAt, updated_at AS updatedAt'

const SUMMARY_COLUMNS = `${SUPPLIER_COLUMNS}, revision, record_count AS recordCount,
  pending_count AS pendingCount, pending_amount AS pendingAmount, oldest_pending AS oldestPending,
  invoiced, invoice_count AS invoiceCount, paid, cheque_count AS chequeCount`

const MONTH_COLUMNS = 'month, invoiced, invoice_count AS invoiceCount, paid, cheque_count AS chequeCount'

const RECORD_COLUMNS = `id, supplier_id AS supplierId,
  invoice_date AS invoiceDate, invoice_no AS invoiceNo, invoice_amount AS invoiceAmount,
  cheque_date AS chequeDate, cheque_no AS chequeNo, cheque_amount AS chequeAmount,
  remark, created_at AS createdAt, updated_at AS updatedAt`

const RECORD_INSERT_COLUMNS = `id, supplier_id, invoice_date, invoice_no, invoice_amount,
  cheque_date, cheque_no, cheque_amount, remark, created_at, updated_at`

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
  'suppliers',
  'supplier_months',
  'months',
] as const

// Reading

export async function listSuppliers(db: D1Database, known: number | null): Promise<SuppliersResponse> {
  if (known !== null) {
    const meta = await db.prepare(META_REVISION).first<{ revision: number }>()
    if (meta!.revision === known)
      return { revision: known, unchanged: true }
  }
  const [meta, suppliers, months] = await db.batch<unknown>([
    db.prepare(META_REVISION),
    db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM suppliers ORDER BY name COLLATE NOCASE`),
    db.prepare(`SELECT ${MONTH_COLUMNS} FROM months ORDER BY month`),
  ])
  return {
    revision: (meta!.results[0] as { revision: number }).revision,
    suppliers: suppliers!.results as SupplierSummary[],
    months: months!.results as MonthTotals[],
  }
}

type Row = LedgerRecord & { _rowid: number }

function stripRowids(rows: Row[]): LedgerRecord[] {
  return rows.map(({ _rowid, ...record }) => record)
}

/**
 * One page of a supplier's records in a scope. Undated records come first,
 * in insertion order, then dated ones by invoice date; the cursor remembers
 * where the page ended, so pages never overlap or skip.
 */
export async function ledgerPage(db: D1Database, supplierId: string, scope: LedgerScope, cursor: string | null, limit = 1000): Promise<LedgerPage> {
  const position = parseCursor(cursor, scope)
  const statements = [
    db.prepare('SELECT revision FROM suppliers WHERE id = ?1').bind(supplierId),
  ]
  if (position.phase === 'undated')
    statements.push(undatedQuery(db, supplierId, scope, position.rowid, limit))
  statements.push(datedQuery(db, supplierId, scope, position.phase === 'dated'
    ? position
    : { date: '', rowid: 0 }, limit))
  if (cursor === null) {
    statements.push(db.prepare(`SELECT DISTINCT CAST(substr(month, 1, 4) AS INTEGER) AS year FROM supplier_months
      WHERE supplier_id = ?1 AND invoice_count > 0 ORDER BY year DESC`).bind(supplierId))
  }
  const results = await db.batch<unknown>(statements)
  const supplier = results[0]!.results[0] as { revision: number } | undefined
  if (!supplier)
    throw new HttpError(404, 'Supplier not found.')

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
    revision: supplier.revision,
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

function undatedQuery(db: D1Database, supplierId: string, scope: LedgerScope, after: number, limit: number): D1PreparedStatement {
  const params: unknown[] = [supplierId, after, limit]
  const filter = chequeFilter(scope, params)
  return db.prepare(`SELECT rowid AS _rowid, ${RECORD_COLUMNS} FROM records
    WHERE supplier_id = ?1 AND invoice_date IS NULL AND rowid > ?2${filter}
    ORDER BY rowid LIMIT ?3`).bind(...params)
}

function datedQuery(db: D1Database, supplierId: string, scope: LedgerScope, after: { date: string, rowid: number }, limit: number): D1PreparedStatement {
  const params: unknown[] = [
    supplierId,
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
    WHERE supplier_id = ?1 AND invoice_date >= ${lowParam}${high}
      AND (invoice_date > ?2 OR (invoice_date = ?2 AND rowid > ?3))${filter}
    ORDER BY invoice_date, rowid LIMIT ?4`).bind(...params)
}

function maxString(a: string, b: string): string {
  return a > b
    ? a
    : b
}

/** Pending records of each supplier, oldest invoice first, at most `limit` each. */
export async function pendingRecords(db: D1Database, supplierIds: string[], limit: number): Promise<LedgerRecord[]> {
  if (supplierIds.length === 0)
    return []
  const statement = db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
    WHERE supplier_id = ?1 AND ${PENDING} ORDER BY invoice_date LIMIT ?2`)
  const results = await db.batch<LedgerRecord>(supplierIds.map(id => statement.bind(id, limit)))
  return results.flatMap(result => result.results)
}

/** Pending records whose supplier name, invoice number or remark contains `query`, ignoring case. */
export async function searchPending(db: D1Database, query: string, limit: number): Promise<{ records: LedgerRecord[], truncated: boolean }> {
  const { results } = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
    WHERE ${PENDING} AND (
      supplier_id IN (SELECT id FROM suppliers WHERE instr(lower(name), ?1) > 0)
      OR instr(lower(invoice_no), ?1) > 0
      OR instr(lower(remark), ?1) > 0
    )
    LIMIT ?2`).bind(query.toLowerCase(), limit + 1).all<LedgerRecord>()
  return {
    records: results.slice(0, limit),
    truncated: results.length > limit,
  }
}

/** The newest invoices by invoice date; creation order breaks ties. */
export async function latestInvoices(db: D1Database, limit: number): Promise<LedgerRecord[]> {
  const { results } = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
    WHERE invoice_date IS NOT NULL ORDER BY invoice_date DESC, created_at DESC LIMIT ?1`).bind(limit).all<LedgerRecord>()
  return results
}

export interface StatsRow { supplierId: string, amount: number, count: number }

/** Invoiced or paid totals per supplier over the months `from`–`to`, `YYYY-MM`. */
export async function periodTotals(db: D1Database, metric: 'invoiced' | 'paid', from: string, to: string): Promise<StatsRow[]> {
  const [amount, count] = metric === 'invoiced'
    ? ['invoiced', 'invoice_count']
    : ['paid', 'cheque_count']
  const { results } = await db.prepare(`SELECT supplier_id AS supplierId, SUM(${amount}) AS amount, SUM(${count}) AS count
    FROM supplier_months WHERE month >= ?1 AND month <= ?2
    GROUP BY supplier_id HAVING SUM(${amount}) <> 0`).bind(from, to).all<StatsRow>()
  return results
}

/** Every record in pages, in storage order; the first page also has every supplier. */
export async function exportPage(db: D1Database, after: number, limit: number): Promise<ExportPage> {
  const statements = [
    db.prepare(META_REVISION),
    db.prepare(`SELECT rowid AS _rowid, ${RECORD_COLUMNS} FROM records WHERE rowid > ?1 ORDER BY rowid LIMIT ?2`).bind(after, limit),
  ]
  if (after === 0) {
    statements.push(
      db.prepare(`SELECT ${SUPPLIER_COLUMNS} FROM suppliers ORDER BY name COLLATE NOCASE`),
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
    page.suppliers = results[2]!.results as Supplier[]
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

async function framed(db: D1Database, supplierId: string, statements: D1PreparedStatement[], monthKeys: string[] | null): Promise<Framed> {
  const all = await db.batch<unknown>([
    db.prepare(`SELECT (${META_REVISION}) AS meta, (SELECT revision FROM suppliers WHERE id = ?1) AS supplier`).bind(supplierId),
    ...statements,
    db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM suppliers WHERE id = ?1`).bind(supplierId),
    db.prepare(META_REVISION),
    monthKeys === null
      ? db.prepare(`SELECT ${MONTH_COLUMNS} FROM months ORDER BY month`)
      : db.prepare(`SELECT ${MONTH_COLUMNS} FROM months WHERE month IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(monthKeys)),
  ])
  const before = all[0]!.results[0] as { meta: number, supplier: number | null }
  const after = all.at(-2)!.results[0] as { revision: number }
  return {
    results: all.slice(1, -3),
    result: {
      revision: { before: before.meta, after: after.revision },
      supplier: (all.at(-3)!.results[0] as SupplierSummary | undefined) ?? null,
      supplierRevision: before.supplier,
      months: { keys: monthKeys, rows: all.at(-1)!.results as MonthTotals[] },
    },
  }
}

/** The answer to a retried write that already went through: the caller cannot follow it and reloads. */
async function retried(db: D1Database, supplier: SupplierSummary | null, record?: LedgerRecord): Promise<WriteResult> {
  const meta = await db.prepare(META_REVISION).first<{ revision: number }>()
  return {
    revision: { before: -1, after: meta!.revision },
    supplier,
    supplierRevision: null,
    months: { keys: [], rows: [] },
    record,
  }
}

async function summary(db: D1Database, id: string): Promise<SupplierSummary | null> {
  return db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM suppliers WHERE id = ?1`).bind(id).first<SupplierSummary>()
}

export async function createSupplier(db: D1Database, input: { id: string, name: string }): Promise<WriteResult> {
  const now = Date.now()
  try {
    const { result } = await framed(db, input.id, [
      db.prepare('INSERT INTO suppliers (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)').bind(input.id, input.name, now),
    ], [])
    return result
  }
  catch (error) {
    if (!isUnique(error))
      throw error
    // A retried request for a supplier that already went through.
    const existing = await summary(db, input.id)
    if (existing && existing.name === input.name)
      return retried(db, existing)
    throw new HttpError(409, `A supplier named "${input.name}" already exists.`)
  }
}

export async function renameSupplier(db: D1Database, id: string, name: string): Promise<WriteResult> {
  let result: WriteResult
  try {
    ({ result } = await framed(db, id, [
      db.prepare('UPDATE suppliers SET name = ?1, updated_at = ?2 WHERE id = ?3').bind(name, Date.now(), id),
    ], []))
  }
  catch (error) {
    if (isUnique(error))
      throw new HttpError(409, `A supplier named "${name}" already exists.`)
    throw error
  }
  if (!result.supplier)
    throw new HttpError(404, 'Supplier not found.')
  return result
}

/** Records go in chunks first: one statement deleting a very large supplier would run past D1's limits. */
export async function deleteSupplier(db: D1Database, id: string): Promise<WriteResult> {
  // The delete trigger removes the records and takes the supplier out of the month totals.
  const { result } = await framed(db, id, [
    db.prepare('DELETE FROM suppliers WHERE id = ?1').bind(id),
  ], null)
  return result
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
  // Only inserts when the supplier exists; ON CONFLICT makes a retried create harmless.
  const { results, result } = await framed(db, record.supplierId, [
    db.prepare(`INSERT INTO records (${RECORD_INSERT_COLUMNS})
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 WHERE EXISTS (SELECT 1 FROM suppliers WHERE id = ?2)
      ON CONFLICT (id) DO NOTHING RETURNING ${RECORD_COLUMNS}`).bind(...recordValues(record)),
  ], recordMonths(record))
  const inserted = results[0]!.results[0] as LedgerRecord | undefined
  if (inserted)
    return { ...result, record: inserted }
  if (!result.supplier)
    throw new HttpError(404, 'Supplier not found.')
  const existing = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records WHERE id = ?1`).bind(record.id).first<LedgerRecord>()
  if (!existing || existing.supplierId !== record.supplierId)
    throw new HttpError(409, 'A record with this id already exists.')
  return retried(db, result.supplier, existing)
}

interface StoredDates { supplierId: string, invoiceDate: string | null, chequeDate: string | null }

async function storedDates(db: D1Database, id: string): Promise<StoredDates | null> {
  return db.prepare('SELECT supplier_id AS supplierId, invoice_date AS invoiceDate, cheque_date AS chequeDate FROM records WHERE id = ?1')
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
  const { results, result } = await framed(db, old.supplierId, [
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
  const { result } = await framed(db, old.supplierId, [
    db.prepare('DELETE FROM records WHERE id = ?1').bind(id),
  ], recordMonths(old))
  return result
}

function recordValues(r: LedgerRecord): (string | number | null)[] {
  return [
    r.id,
    r.supplierId,
    r.invoiceDate,
    r.invoiceNo,
    r.invoiceAmount,
    r.chequeDate,
    r.chequeNo,
    r.chequeAmount,
    r.remark,
    r.createdAt,
    r.updatedAt,
  ]
}

function isUnique(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}

// Import. The data goes into staging copies of the tables, built from the
// live schema, in chunks small enough for D1's limits; commit then swaps the
// copies in with one transaction, so a failed import changes nothing.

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

export async function startImport(db: D1Database): Promise<string> {
  const id = crypto.randomUUID()
  const schema = await liveSchema(db)
  await db.batch([
    ...STAGED.map(table => db.prepare(`DROP TABLE IF EXISTS import_${table}`)),
    ...stagingSchema(schema).map(sql => db.prepare(sql)),
    db.prepare('UPDATE meta SET import_id = ?1, import_seq = 0, import_token = NULL, import_mark = 0 WHERE id = 1').bind(id),
  ])
  return id
}

async function chunkState(db: D1Database, id: string, seq: number): Promise<'apply' | 'applied'> {
  const meta = await db.prepare('SELECT import_id AS id, import_seq AS seq FROM meta WHERE id = 1').first<{ id: string | null, seq: number }>()
  if (meta!.id !== id)
    throw new HttpError(409, 'This import is no longer running. Start it again.')
  if (seq <= meta!.seq)
    return 'applied'
  if (seq !== meta!.seq + 1)
    throw new HttpError(409, 'A part of this import went missing. Start it again.')
  return 'apply'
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

export async function importSuppliers(db: D1Database, id: string, seq: number, suppliers: Supplier[]): Promise<void> {
  if (await chunkState(db, id, seq) === 'applied')
    return
  const ids = new Set<string>()
  for (const supplier of suppliers) {
    if (ids.has(supplier.id))
      throw new HttpError(400, `Duplicate supplier id ${supplier.id}.`)
    ids.add(supplier.id)
  }
  try {
    await applyChunk(db, id, seq, token => jsonChunks(suppliers).map(json =>
      db.prepare(`INSERT INTO import_suppliers (id, name, created_at, updated_at)
        SELECT value ->> '$.id', value ->> '$.name', value ->> '$.createdAt', value ->> '$.updatedAt'
        FROM json_each(?2) WHERE ${CLAIMED}`).bind(token, json),
    ))
  }
  catch (error) {
    if (error instanceof Error && error.message.includes('import_suppliers.name'))
      throw new HttpError(400, 'Two suppliers in the file have the same name.')
    if (isUnique(error))
      throw new HttpError(400, 'Two suppliers in the file have the same id.')
    throw error
  }
}

export async function importRecords(db: D1Database, id: string, seq: number, records: LedgerRecord[]): Promise<void> {
  if (await chunkState(db, id, seq) === 'applied')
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
      WHERE value ->> '$.supplierId' NOT IN (SELECT id FROM import_suppliers) LIMIT 1`).bind(json),
    db.prepare(`SELECT id FROM import_records WHERE id IN (SELECT value ->> '$.id' FROM json_each(?1)) LIMIT 1`).bind(json),
  ]))
  for (let i = 0; i < checks.length; i += 2) {
    const orphan = checks[i]!.results[0]
    if (orphan)
      throw new HttpError(400, `Record ${orphan.id} belongs to an unknown supplier.`)
    const duplicate = checks[i + 1]!.results[0]
    if (duplicate)
      throw new HttpError(400, `Duplicate record id ${duplicate.id}.`)
  }
  await applyChunk(db, id, seq, token => [
    ...chunks.map(json => db.prepare(`INSERT INTO import_records (${RECORD_INSERT_COLUMNS})
      SELECT value ->> '$.id', value ->> '$.supplierId', value ->> '$.invoiceDate', value ->> '$.invoiceNo',
        value ->> '$.invoiceAmount', value ->> '$.chequeDate', value ->> '$.chequeNo', value ->> '$.chequeAmount',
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
    `INSERT INTO ${prefix}supplier_months (supplier_id, month, ${amount}, ${count})
      SELECT supplier_id, substr(${date}, 1, 7), SUM(${amountOf}), COUNT(*)
      FROM ${records} WHERE ${filter} AND ${date} IS NOT NULL GROUP BY 1, 2
      ON CONFLICT (supplier_id, month) DO UPDATE SET ${amount} = ${amount} + excluded.${amount}, ${count} = ${count} + excluded.${count}`,
    `INSERT INTO ${prefix}months (month, ${amount}, ${count})
      SELECT substr(${date}, 1, 7), SUM(${amountOf}), COUNT(*)
      FROM ${records} WHERE ${filter} AND ${date} IS NOT NULL GROUP BY 1
      ON CONFLICT (month) DO UPDATE SET ${amount} = ${amount} + excluded.${amount}, ${count} = ${count} + excluded.${count}`,
  ]
  return [
    ...months('invoice_date', 'invoice_amount', 'invoiced', 'invoice_count'),
    ...months('cheque_date', 'cheque_amount', 'paid', 'cheque_count'),
    `UPDATE ${prefix}suppliers SET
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
      SELECT supplier_id,
        COUNT(*) AS add_records,
        SUM(CASE WHEN invoice_date IS NULL THEN 0 ELSE invoice_amount END) AS add_invoiced,
        COUNT(invoice_date) AS add_invoices,
        SUM(CASE WHEN cheque_date IS NULL THEN 0 ELSE cheque_amount END) AS add_paid,
        COUNT(cheque_date) AS add_cheques,
        SUM(${PENDING}) AS add_pending,
        SUM(CASE WHEN ${PENDING} THEN invoice_amount ELSE 0 END) AS add_pending_amount,
        MIN(CASE WHEN ${PENDING} THEN invoice_date END) AS oldest
      FROM ${records} WHERE ${filter} GROUP BY supplier_id
    ) AS c
    WHERE ${prefix}suppliers.id = c.supplier_id`,
  ]
}

export async function commitImport(db: D1Database, id: string, expected: { suppliers: number, records: number }): Promise<void> {
  const meta = await db.prepare('SELECT import_id AS id FROM meta WHERE id = 1').first<{ id: string | null }>()
  if (meta!.id !== id)
    throw new HttpError(409, 'This import is no longer running. Start it again.')
  const counts = await db.prepare(`SELECT (SELECT COUNT(*) FROM import_suppliers) AS suppliers,
    (SELECT COUNT(*) FROM import_records) AS records,
    (SELECT coalesce(SUM(record_count), 0) FROM import_suppliers) AS counted`).first<{ suppliers: number, records: number, counted: number }>()
  if (counts!.suppliers !== expected.suppliers || counts!.records !== expected.records || counts!.counted !== counts!.records)
    throw new HttpError(400, 'The import is incomplete; nothing was changed. Start it again.')
  // Dropping the live tables drops their triggers; they are put back from their stored definitions.
  const triggers = (await liveSchema(db)).filter(row => row.type === 'trigger')
  await db.batch([
    ...STAGED.map(table => db.prepare(`DROP TABLE ${table}`)),
    ...STAGED.map(table => db.prepare(`ALTER TABLE import_${table} RENAME TO ${table}`)),
    ...triggers.map(row => db.prepare(row.sql)),
    db.prepare(`UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)),
      import_id = NULL, import_seq = 0, import_token = NULL, import_mark = 0 WHERE id = 1`),
    db.prepare(`UPDATE suppliers SET revision = (${META_REVISION})`),
  ])
}

export async function abortImport(db: D1Database, id: string): Promise<void> {
  const meta = await db.prepare('SELECT import_id AS id FROM meta WHERE id = 1').first<{ id: string | null }>()
  if (meta!.id !== id)
    return
  await db.batch([
    ...STAGED.map(table => db.prepare(`DROP TABLE IF EXISTS import_${table}`)),
    db.prepare('UPDATE meta SET import_id = NULL, import_seq = 0, import_token = NULL, import_mark = 0 WHERE id = 1'),
  ])
}
