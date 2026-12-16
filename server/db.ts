import type { LedgerRecord, RecordFields, Snapshot, Supplier } from '../shared/types.ts'
import type { ImportBody } from './schema.ts'
import { HttpError } from './http.ts'

const SUPPLIER_COLUMNS = 'id, name, created_at AS createdAt, updated_at AS updatedAt'

const RECORD_COLUMNS = `id, supplier_id AS supplierId,
  invoice_date AS invoiceDate, invoice_no AS invoiceNo, invoice_amount AS invoiceAmount,
  cheque_date AS chequeDate, cheque_no AS chequeNo, cheque_amount AS chequeAmount,
  remark, created_at AS createdAt, updated_at AS updatedAt`

const FIELD_COLUMNS: Record<keyof RecordFields, string> = {
  invoiceDate: 'invoice_date',
  invoiceNo: 'invoice_no',
  invoiceAmount: 'invoice_amount',
  chequeDate: 'cheque_date',
  chequeNo: 'cheque_no',
  chequeAmount: 'cheque_amount',
  remark: 'remark',
}

const INSERT_SUPPLIER = 'INSERT INTO suppliers (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
const INSERT_RECORD = `INSERT INTO records (id, supplier_id, invoice_date, invoice_no, invoice_amount,
  cheque_date, cheque_no, cheque_amount, remark, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

export async function getSnapshot(db: D1Database): Promise<Snapshot> {
  const [suppliers, records] = await db.batch<Supplier | LedgerRecord>([
    db.prepare(`SELECT ${SUPPLIER_COLUMNS} FROM suppliers ORDER BY name COLLATE NOCASE`),
    db.prepare(`SELECT ${RECORD_COLUMNS} FROM records
      ORDER BY supplier_id, invoice_date IS NULL, invoice_date, created_at`),
  ])
  return {
    suppliers: suppliers!.results as Supplier[],
    records: records!.results as LedgerRecord[],
  }
}

export async function createSupplier(db: D1Database, input: { id: string, name: string }): Promise<Supplier> {
  const now = Date.now()
  const supplier: Supplier = {
    id: input.id,
    name: input.name,
    createdAt: now,
    updatedAt: now,
  }
  try {
    await db.prepare(INSERT_SUPPLIER).bind(supplier.id, supplier.name, now, now).run()
  }
  catch (error) {
    const existing = await db.prepare(`SELECT ${SUPPLIER_COLUMNS} FROM suppliers WHERE id = ?`).bind(input.id).first<Supplier>()
    // A retried request for a supplier that already went through.
    if (existing && existing.name === input.name)
      return existing
    throw conflictOr(error, `A supplier named "${input.name}" already exists.`)
  }
  return supplier
}

export async function renameSupplier(db: D1Database, id: string, name: string): Promise<Supplier> {
  try {
    const supplier = await db.prepare(`UPDATE suppliers SET name = ?, updated_at = ? WHERE id = ? RETURNING ${SUPPLIER_COLUMNS}`)
      .bind(name, Date.now(), id)
      .first<Supplier>()
    if (!supplier)
      throw new HttpError(404, 'Supplier not found.')
    return supplier
  }
  catch (error) {
    throw conflictOr(error, `A supplier named "${name}" already exists.`)
  }
}

export async function deleteSupplier(db: D1Database, id: string): Promise<void> {
  // Records go first explicitly rather than relying on the cascade alone.
  await db.batch([
    db.prepare('DELETE FROM records WHERE supplier_id = ?').bind(id),
    db.prepare('DELETE FROM suppliers WHERE id = ?').bind(id),
  ])
}

export async function createRecord(db: D1Database, input: Omit<LedgerRecord, 'createdAt' | 'updatedAt'>): Promise<LedgerRecord> {
  const now = Date.now()
  const record: LedgerRecord = { ...input, createdAt: now, updatedAt: now }
  const supplier = await db.prepare('SELECT 1 FROM suppliers WHERE id = ?').bind(record.supplierId).first()
  if (!supplier)
    throw new HttpError(404, 'Supplier not found.')
  // ON CONFLICT makes a retried create harmless.
  const inserted = await db.prepare(`${INSERT_RECORD} ON CONFLICT (id) DO NOTHING RETURNING ${RECORD_COLUMNS}`)
    .bind(...recordValues(record))
    .first<LedgerRecord>()
  if (inserted)
    return inserted
  const existing = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records WHERE id = ?`).bind(record.id).first<LedgerRecord>()
  if (!existing || existing.supplierId !== record.supplierId)
    throw new HttpError(409, 'A record with this id already exists.')
  return existing
}

export async function updateRecord(db: D1Database, id: string, patch: Partial<RecordFields>): Promise<LedgerRecord> {
  const entries = Object.entries(patch) as [keyof RecordFields, unknown][]
  const assignments = entries.map(([key]) => `${FIELD_COLUMNS[key]} = ?`)
  const record = await db.prepare(`UPDATE records SET ${assignments.join(', ')}, updated_at = ? WHERE id = ? RETURNING ${RECORD_COLUMNS}`)
    .bind(...entries.map(([, value]) => value), Date.now(), id)
    .first<LedgerRecord>()
  if (!record)
    throw new HttpError(404, 'Record not found.')
  return record
}

export async function deleteRecord(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM records WHERE id = ?').bind(id).run()
}

/** Replaces every supplier and record in one transaction. */
export async function replaceAll(db: D1Database, data: ImportBody): Promise<void> {
  checkIntegrity(data)
  const insertSupplier = db.prepare(INSERT_SUPPLIER)
  const insertRecord = db.prepare(INSERT_RECORD)
  await db.batch([
    db.prepare('DELETE FROM records'),
    db.prepare('DELETE FROM suppliers'),
    ...data.suppliers.map(s => insertSupplier.bind(s.id, s.name, s.createdAt, s.updatedAt)),
    ...data.records.map(r => insertRecord.bind(...recordValues(r))),
  ])
}

function checkIntegrity(data: ImportBody): void {
  const supplierIds = new Set<string>()
  const names = new Set<string>()
  for (const supplier of data.suppliers) {
    if (supplierIds.has(supplier.id))
      throw new HttpError(400, `Duplicate supplier id ${supplier.id}.`)
    if (names.has(supplier.name.toLowerCase()))
      throw new HttpError(400, `Duplicate supplier name "${supplier.name}".`)
    supplierIds.add(supplier.id)
    names.add(supplier.name.toLowerCase())
  }
  const recordIds = new Set<string>()
  for (const record of data.records) {
    if (recordIds.has(record.id))
      throw new HttpError(400, `Duplicate record id ${record.id}.`)
    if (!supplierIds.has(record.supplierId))
      throw new HttpError(400, `Record ${record.id} belongs to an unknown supplier.`)
    recordIds.add(record.id)
  }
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

function conflictOr(error: unknown, message: string): unknown {
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed'))
    return new HttpError(409, message)
  return error
}
