// Reads backup files: the v2 format this app writes, and the JSON array that
// the old localStorage version (v1.x) downloaded from its "Backup" button.

import type { BackupFile, LedgerRecord, Snapshot, Supplier } from './types.ts'
import { isValidDate, localDateString } from './dates.ts'
import { toCents } from './money.ts'

export type BackupKind = 'v2' | 'legacy'

export interface ParsedBackup {
  kind: BackupKind
  snapshot: Snapshot
  warnings: string[]
}

export interface ParseOptions {
  /** Used for createdAt/updatedAt of converted rows. */
  now?: number
  newId?: () => string
}

export function isBackupFile(data: unknown): data is BackupFile {
  return isObject(data) && data.format === 'supplier-records' && data.version === 2
    && Array.isArray(data.suppliers) && Array.isArray(data.records)
}

export function isLegacyBackup(data: unknown): data is unknown[] {
  return Array.isArray(data) && data.every(item => isObject(item) && 'supplierName' in item && Array.isArray(item.items))
}

/** Detects the format and returns a snapshot ready for `POST /api/import`. */
export function parseBackup(data: unknown, options: ParseOptions = {}): ParsedBackup {
  if (isBackupFile(data)) {
    return {
      kind: 'v2',
      snapshot: { suppliers: data.suppliers, records: data.records },
      warnings: [],
    }
  }
  if (isLegacyBackup(data)) {
    return {
      kind: 'legacy',
      ...convertLegacyBackup(data, options),
    }
  }
  throw new Error('This file is not a Supplier Records backup.')
}

/**
 * Converts the old app's backup. Dates there are epoch milliseconds of local
 * midnight, so they are read in the time zone of whoever runs this; run it on a
 * device set to the time zone the records were entered in.
 */
export function convertLegacyBackup(accounts: unknown[], options: ParseOptions = {}): Omit<ParsedBackup, 'kind'> {
  const now = options.now ?? Date.now()
  const newId = options.newId ?? (() => crypto.randomUUID())
  const warnings: string[] = []
  const suppliers: Supplier[] = []
  const records: LedgerRecord[] = []
  const usedNames = new Set<string>()
  const usedRecordIds = new Set<string>()
  let sequence = 0

  for (const account of accounts) {
    if (!isObject(account))
      continue
    const baseName = text(account.supplierName).trim() || 'Unnamed supplier'
    let name = baseName
    for (let n = 2; usedNames.has(name.toLowerCase()); n++)
      name = `${baseName} (${n})`
    if (name !== baseName)
      warnings.push(`Supplier "${baseName}" appears more than once; the copy was renamed "${name}".`)
    usedNames.add(name.toLowerCase())

    const supplier: Supplier = {
      id: newId(),
      name,
      createdAt: now,
      updatedAt: now,
    }
    suppliers.push(supplier)

    const items = Array.isArray(account.items)
      ? account.items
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
        supplierId: supplier.id,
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
    snapshot: { suppliers, records },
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The first problem that would make the server refuse a snapshot, or null. */
export function checkSnapshot(snapshot: Snapshot): string | null {
  const supplierIds = new Set<string>()
  const names = new Set<string>()
  for (const supplier of snapshot.suppliers) {
    const name = supplier.name.trim().toLowerCase()
    if (supplierIds.has(supplier.id))
      return `Two suppliers have the id ${supplier.id}.`
    if (names.has(name))
      return `Two suppliers are named "${supplier.name.trim()}".`
    supplierIds.add(supplier.id)
    names.add(name)
  }
  const recordIds = new Set<string>()
  for (const record of snapshot.records) {
    if (recordIds.has(record.id))
      return `Two records have the id ${record.id}.`
    if (!supplierIds.has(record.supplierId))
      return `Record ${record.id} belongs to an unknown supplier.`
    recordIds.add(record.id)
  }
  return null
}

export interface BackupSummary {
  suppliers: number
  records: number
  invoiced: number
  paid: number
  firstDate: string | null
  lastDate: string | null
}

export function summarize(snapshot: Snapshot): BackupSummary {
  let invoiced = 0
  let paid = 0
  let firstDate: string | null = null
  let lastDate: string | null = null
  for (const record of snapshot.records) {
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
    suppliers: snapshot.suppliers.length,
    records: snapshot.records.length,
    invoiced,
    paid,
    firstDate,
    lastDate,
  }
}
