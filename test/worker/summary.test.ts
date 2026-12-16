import type { LedgerRecord, RecordFields } from '../../shared/types.ts'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import * as db from '../../server/db.ts'

const DB = env.DB

/** A small deterministic generator, so a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)]!
}

const DATES = [
  null,
  '2024-12-31',
  '2025-01-01',
  '2025-01-15',
  '2025-02-28',
  '2025-03-01',
  '2026-07-04',
] as const

function randomFields(next: () => number): Partial<RecordFields> {
  const fields: Partial<RecordFields> = {}
  if (next() < 0.6)
    fields.invoiceDate = pick(next, DATES)
  if (next() < 0.5)
    fields.invoiceNo = pick(next, ['', '  ', 'INV-1', 'INV-2'])
  if (next() < 0.6)
    fields.invoiceAmount = pick(next, [0, 1, 250, -40, 99_999])
  if (next() < 0.5)
    fields.chequeDate = pick(next, DATES)
  if (next() < 0.4)
    fields.chequeAmount = pick(next, [0, 250, 17])
  if (next() < 0.2)
    fields.remark = pick(next, ['', 'note'])
  return fields
}

/** Rebuilds every summary from the records alone, with the import's SQL, and compares. */
async function expectSummariesMatchRecords(): Promise<void> {
  const staging = db.stagingSchema(await db.liveSchema(DB))
  await DB.batch([
    ...[
      'records',
      'suppliers',
      'supplier_months',
      'months',
    ].map(t => DB.prepare(`DROP TABLE IF EXISTS import_${t}`)),
    ...staging.map(sql => DB.prepare(sql)),
    DB.prepare('INSERT INTO import_suppliers (id, name, created_at, updated_at) SELECT id, name, created_at, updated_at FROM suppliers'),
    DB.prepare('INSERT INTO import_records SELECT * FROM records'),
    ...db.summaryStatements('import_', 'true').map(sql => DB.prepare(sql)),
  ])
  const columns = 'id, record_count, pending_count, pending_amount, oldest_pending, invoiced, invoice_count, paid, cheque_count'
  const pairs = [
    [`SELECT ${columns} FROM suppliers ORDER BY id`, `SELECT ${columns} FROM import_suppliers ORDER BY id`],
    ['SELECT * FROM supplier_months ORDER BY supplier_id, month', 'SELECT * FROM import_supplier_months ORDER BY supplier_id, month'],
    ['SELECT * FROM months ORDER BY month', 'SELECT * FROM import_months ORDER BY month'],
  ] as const
  for (const [live, rebuilt] of pairs) {
    const [a, b] = await DB.batch([
      DB.prepare(live),
      DB.prepare(rebuilt),
    ])
    expect(a!.results).toEqual(b!.results)
  }
  await DB.batch([
    'records',
    'suppliers',
    'supplier_months',
    'months',
  ].map(t => DB.prepare(`DROP TABLE import_${t}`)))
}

describe('summaries kept by triggers', () => {
  it('match a rebuild from the records after random edits', async () => {
    const next = random(20261216)
    const suppliers = ['s-a', 's-b', 's-c']
    for (const id of suppliers)
      await db.createSupplier(DB, { id, name: `Supplier ${id}` })

    const live: string[] = []
    let created = 0
    for (let step = 0; step < 300; step++) {
      const roll = next()
      if (roll < 0.4 || live.length === 0) {
        const id = `r-${created++}`
        await db.createRecord(DB, {
          id,
          supplierId: pick(next, suppliers),
          invoiceDate: null,
          invoiceNo: '',
          invoiceAmount: 0,
          chequeDate: null,
          chequeNo: '',
          chequeAmount: 0,
          remark: '',
          ...randomFields(next),
        })
        live.push(id)
      }
      else if (roll < 0.85) {
        const fields = randomFields(next)
        if (Object.keys(fields).length)
          await db.updateRecord(DB, pick(next, live), fields)
      }
      else {
        const index = Math.floor(next() * live.length)
        await db.deleteRecord(DB, live[index]!)
        live.splice(index, 1)
      }
      if (step % 100 === 99)
        await expectSummariesMatchRecords()
    }
  })

  it('drops everything of a deleted supplier in one write', async () => {
    await db.createSupplier(DB, { id: 's-big', name: 'Big' })
    for (let i = 0; i < 7; i++) {
      await db.createRecord(DB, {
        id: `big-${i}`,
        supplierId: 's-big',
        // 1999-0x: months no other supplier has, so their rows must go too.
        invoiceDate: i < 2
          ? `1999-0${1 + i}-10`
          : `2025-0${1 + (i % 3)}-10`,
        invoiceNo: `B${i}`,
        invoiceAmount: 100,
        chequeDate: i % 2
          ? '2025-06-01'
          : null,
        chequeNo: '',
        chequeAmount: i % 2
          ? 100
          : 0,
        remark: '',
      })
    }
    const revision = (await db.listSuppliers(DB, null)).revision
    const result = await db.deleteSupplier(DB, 's-big')
    expect(result.revision.before).toBe(revision)
    expect(result.revision.after).toBeGreaterThan(revision)
    expect(result.supplier).toBeNull()
    expect(result.months.keys).toBeNull()
    expect(result.months.rows.some(m => m.month.startsWith('1999-'))).toBe(false)
    const left = await DB.prepare(`SELECT (SELECT COUNT(*) FROM records WHERE supplier_id = 's-big') AS records,
      (SELECT COUNT(*) FROM supplier_months WHERE supplier_id = 's-big') AS months,
      (SELECT COUNT(*) FROM months WHERE month LIKE '1999-%') AS lone`).first()
    expect(left).toEqual({ records: 0, months: 0, lone: 0 })
    await expectSummariesMatchRecords()
  })

  it('moves revisions forward on every change', async () => {
    const before = (await db.listSuppliers(DB, null)).revision
    const created = await db.createSupplier(DB, { id: 's-rev', name: 'Revisions' })
    expect(created.revision.before).toBe(before)
    expect(created.revision.after).toBeGreaterThan(before)
    expect(created.supplier!.revision).toBe(created.revision.after)

    const record = await db.createRecord(DB, {
      id: 'rev-1',
      supplierId: 's-rev',
      invoiceDate: '2026-01-02',
      invoiceNo: 'X',
      invoiceAmount: 5,
      chequeDate: null,
      chequeNo: '',
      chequeAmount: 0,
      remark: '',
    })
    expect(record.supplierRevision).toBe(created.supplier!.revision)
    expect(record.supplier!.revision).toBeGreaterThan(created.supplier!.revision)
    expect(record.months).toEqual({
      keys: ['2026-01'],
      rows: [
        expect.objectContaining({ month: '2026-01' }),
      ],
    })

    // A remark changes no total but still moves the revision.
    const remark = await db.updateRecord(DB, 'rev-1', { remark: 'hello' })
    expect(remark.revision.before).toBe(record.revision.after)
    expect(remark.supplier!.revision).toBeGreaterThan(record.supplier!.revision)
    expect(remark.supplier!.pendingCount).toBe(1)

    expect(await db.listSuppliers(DB, remark.revision.after)).toEqual({ revision: remark.revision.after, unchanged: true })
  })
})

describe('query plans', () => {
  async function plan(sql: string, ...params: unknown[]): Promise<string> {
    const { results } = await DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>()
    return results.map(r => r.detail).join('\n')
  }

  it('reach records through indexes', async () => {
    const pending = `SELECT invoice_date FROM records WHERE supplier_id = ?1 AND ${db.PENDING} AND invoice_date IS NOT NULL ORDER BY invoice_date LIMIT 1`
    expect(await plan(pending, 'x')).toMatch(/USING (COVERING )?INDEX records_pending__/)

    const ledger = `SELECT * FROM records WHERE supplier_id = ?1 AND invoice_date >= ?2 AND invoice_date < ?3
      AND (invoice_date > ?4 OR (invoice_date = ?4 AND rowid > ?5)) ORDER BY invoice_date, rowid LIMIT 10`
    const ledgerPlan = await plan(ledger, 'x', '2026-01-01', '2027-01-01', '', 0)
    expect(ledgerPlan).toMatch(/USING INDEX records_supplier__\w \(supplier_id=\? AND invoice_date>\? AND invoice_date<\?\)/)
    expect(ledgerPlan).not.toMatch(/TEMP B-TREE/)

    const latest = 'SELECT * FROM records WHERE invoice_date IS NOT NULL ORDER BY invoice_date DESC, created_at DESC LIMIT 8'
    expect(await plan(latest)).toMatch(/USING INDEX records_invoice_date__/)
    expect(await plan(latest)).not.toMatch(/TEMP B-TREE/)

    // A search reads only the pending rows, never the whole table.
    const search = `SELECT id FROM records WHERE ${db.PENDING} AND (
      supplier_id IN (SELECT id FROM suppliers WHERE instr(lower(name), ?1) > 0)
      OR instr(lower(invoice_no), ?1) > 0 OR instr(lower(remark), ?1) > 0) LIMIT 10`
    const searchPlan = await plan(search, 'x')
    expect(searchPlan).toMatch(/SCAN records USING (COVERING )?INDEX records_pending__/)
    expect(searchPlan).not.toMatch(/SCAN records\n|SCAN records$/)
  })
})

describe('ledger pages', () => {
  it('walk a scope in pages without gaps or repeats', async () => {
    await db.createSupplier(DB, { id: 's-page', name: 'Pages' })
    const dates = [
      null,
      null,
      '2025-12-31',
      '2026-01-01',
      '2026-01-01',
      '2026-01-01',
      '2026-03-05',
      null,
      '2026-12-31',
      '2027-01-01',
    ]
    const ids: string[] = []
    for (const [i, date] of dates.entries()) {
      const id = `p-${i}`
      ids.push(id)
      await db.createRecord(DB, {
        id,
        supplierId: 's-page',
        invoiceDate: date,
        invoiceNo: `P${i}`,
        invoiceAmount: 10,
        chequeDate: i % 3 === 0
          ? `2026-0${1 + (i % 9)}-15`
          : null,
        chequeNo: '',
        chequeAmount: 0,
        remark: '',
      })
    }

    async function walk(scope: Parameters<typeof db.ledgerPage>[2], limit: number): Promise<{ ids: string[], years?: number[] }> {
      const seen: string[] = []
      let cursor: string | null = null
      let years: number[] | undefined
      for (let guard = 0; guard < 50; guard++) {
        const page = await db.ledgerPage(DB, 's-page', scope, cursor, limit)
        years ??= page.years
        seen.push(...page.records.map((r: LedgerRecord) => r.id))
        cursor = page.next
        if (!cursor)
          break
      }
      return { ids: seen, years }
    }

    for (const limit of [1, 2, 3, 100]) {
      const all = await walk({ kind: 'all' }, limit)
      expect(all.ids).toEqual([
        'p-0',
        'p-1',
        'p-7',
        'p-2',
        'p-3',
        'p-4',
        'p-5',
        'p-6',
        'p-8',
        'p-9',
      ])
      expect(all.years).toEqual([2027, 2026, 2025])

      const year = await walk({ kind: 'year', year: 2026 }, limit)
      expect(year.ids).toEqual([
        'p-0',
        'p-1',
        'p-7',
        'p-3',
        'p-4',
        'p-5',
        'p-6',
        'p-8',
      ])

      const invoiceRange = await walk({
        kind: 'range',
        field: 'invoice',
        from: '2026-01-01',
        to: '2026-03-05',
      }, limit)
      expect(invoiceRange.ids).toEqual(['p-3', 'p-4', 'p-5', 'p-6'])

      const chequeRange = await walk({
        kind: 'range',
        field: 'cheque',
        from: '2026-01-01',
        to: '2026-04-30',
      }, limit)
      expect(chequeRange.ids.sort()).toEqual(['p-0', 'p-3', 'p-9'])
    }
    expect(ids).toHaveLength(10)
  })
})
