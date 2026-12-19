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
      'accounts',
      'account_months',
      'months',
    ].map(t => DB.prepare(`DROP TABLE IF EXISTS import_${t}`)),
    ...staging.map(sql => DB.prepare(sql)),
    DB.prepare('INSERT INTO import_accounts (id, book, name, created_at, updated_at) SELECT id, book, name, created_at, updated_at FROM accounts'),
    DB.prepare('INSERT INTO import_records SELECT * FROM records'),
    ...db.summaryStatements('import_', 'true').map(sql => DB.prepare(sql)),
  ])
  const columns = 'id, record_count, pending_count, pending_amount, oldest_pending, invoiced, invoice_count, paid, cheque_count'
  const pairs = [
    [`SELECT ${columns} FROM accounts ORDER BY id`, `SELECT ${columns} FROM import_accounts ORDER BY id`],
    ['SELECT * FROM account_months ORDER BY account_id, month', 'SELECT * FROM import_account_months ORDER BY account_id, month'],
    ['SELECT * FROM months ORDER BY book, month', 'SELECT * FROM import_months ORDER BY book, month'],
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
    'accounts',
    'account_months',
    'months',
  ].map(t => DB.prepare(`DROP TABLE import_${t}`)))
}

describe('summaries kept by triggers', () => {
  it('match a rebuild from the records after random edits', async () => {
    const next = random(20261216)
    // Two in one book and one in another, so totals must stay apart by book.
    const accounts = ['s-a', 's-b', 'c-c']
    for (const id of accounts) {
      await db.createAccount(DB, {
        id,
        book: id.startsWith('c-')
          ? 'customer'
          : 'supplier',
        name: `Account ${id}`,
      })
    }

    const live: string[] = []
    let created = 0
    for (let step = 0; step < 300; step++) {
      const roll = next()
      if (roll < 0.4 || live.length === 0) {
        const id = `r-${created++}`
        await db.createRecord(DB, {
          id,
          accountId: pick(next, accounts),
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

  it('drops everything of a deleted account in one write', async () => {
    await db.createAccount(DB, { id: 's-big', book: 'supplier', name: 'Big' })
    for (let i = 0; i < 7; i++) {
      await db.createRecord(DB, {
        id: `big-${i}`,
        accountId: 's-big',
        // 1999-0x: months no other account has, so their rows must go too.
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
    const revision = (await db.listAccounts(DB, null)).revision
    const result = await db.deleteAccount(DB, 's-big')
    expect(result.revision.before).toBe(revision)
    expect(result.revision.after).toBeGreaterThan(revision)
    expect(result.account).toBeNull()
    expect(result.months.book).toBe('supplier')
    expect(result.months.keys).toBeNull()
    expect(result.months.rows.every(m => m.book === 'supplier')).toBe(true)
    expect(result.months.rows.some(m => m.month.startsWith('1999-'))).toBe(false)
    const left = await DB.prepare(`SELECT (SELECT COUNT(*) FROM records WHERE account_id = 's-big') AS records,
      (SELECT COUNT(*) FROM account_months WHERE account_id = 's-big') AS months,
      (SELECT COUNT(*) FROM months WHERE month LIKE '1999-%') AS lone`).first()
    expect(left).toEqual({ records: 0, months: 0, lone: 0 })
    await expectSummariesMatchRecords()
  })

  it('moves totals with the records when accounts merge', async () => {
    const next = random(20261219)
    const accounts = ['m-1', 'm-2', 'm-3']
    for (const id of accounts)
      await db.createAccount(DB, { id, book: 'customer', name: `Merge ${id}` })
    for (let i = 0; i < 60; i++) {
      await db.createRecord(DB, {
        id: `m-r${i}`,
        accountId: pick(next, accounts),
        invoiceDate: null,
        invoiceNo: '',
        invoiceAmount: 0,
        chequeDate: null,
        chequeNo: '',
        chequeAmount: 0,
        remark: '',
        ...randomFields(next),
      })
    }
    const counts = Object.fromEntries((await db.listAccounts(DB, null) as { accounts: { id: string, recordCount: number }[] })
      .accounts.filter(a => a.id.startsWith('m-')).map(a => [a.id, a.recordCount]))

    const first = await db.mergeAccounts(DB, 'm-2', 'm-1', null)
    expect(first.account).toMatchObject({ id: 'm-1', name: 'Merge m-1', recordCount: counts['m-1']! + counts['m-2']! })
    expect(first.account!.revision).toBe(first.revision.after)
    expect(first.months).toEqual({ book: 'customer', keys: [], rows: [] })
    await expectSummariesMatchRecords()

    // The account merged into takes the name of the one merged away.
    const second = await db.mergeAccounts(DB, 'm-3', 'm-1', 'Merge m-3')
    expect(second.revision.before).toBe(first.revision.after)
    expect(second.account).toMatchObject({ id: 'm-1', name: 'Merge m-3', recordCount: 60 })
    await expectSummariesMatchRecords()

    const left = await DB.prepare(`SELECT (SELECT COUNT(*) FROM accounts WHERE id IN ('m-2', 'm-3')) AS accounts,
      (SELECT COUNT(*) FROM records WHERE id LIKE 'm-r%' AND account_id <> 'm-1') AS records,
      (SELECT merge_from IS NULL AND merge_into IS NULL FROM meta) AS cleared`).first()
    expect(left).toEqual({ accounts: 0, records: 0, cleared: 1 })
    // Outside a merge, records still stay in their account.
    await db.createAccount(DB, { id: 'm-4', book: 'customer', name: 'Merge m-4' })
    await expect(DB.prepare(`UPDATE records SET account_id = 'm-4' WHERE id = 'm-r0'`).run()).rejects.toThrow('cannot move to another account')
  })

  it('leaves both accounts alone when the one merged into is deleted meanwhile', async () => {
    for (const id of ['r-1', 'r-2'])
      await db.createAccount(DB, { id, book: 'customer', name: `Race ${id}` })
    for (const [i, accountId] of ['r-1', 'r-2', 'r-2'].entries()) {
      await db.createRecord(DB, {
        id: `r-r${i}`,
        accountId,
        invoiceDate: '2025-01-15',
        invoiceNo: '',
        invoiceAmount: 100,
        chequeDate: null,
        chequeNo: '',
        chequeAmount: 0,
        remark: '',
      })
    }
    // Another device deletes r-1 after the merge has read both accounts and before its batch runs.
    const racing = new Proxy(DB, {
      get(target, key) {
        if (key === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            await db.deleteAccount(DB, 'r-1')
            return target.batch(statements)
          }
        }
        const value = Reflect.get(target, key)
        return typeof value === 'function'
          ? value.bind(target)
          : value
      },
    })

    await expect(db.mergeAccounts(racing, 'r-2', 'r-1', null)).rejects.toMatchObject({ status: 404 })
    const left = await DB.prepare(`SELECT (SELECT COUNT(*) FROM accounts WHERE id = 'r-2') AS account,
      (SELECT COUNT(*) FROM records WHERE account_id = 'r-2') AS records,
      (SELECT COUNT(*) FROM records WHERE id LIKE 'r-r%' AND account_id NOT IN (SELECT id FROM accounts)) AS orphans,
      (SELECT merge_from IS NULL AND merge_into IS NULL FROM meta) AS cleared`).first()
    expect(left).toEqual({
      account: 1,
      records: 2,
      orphans: 0,
      cleared: 1,
    })
    await expectSummariesMatchRecords()
  })

  it('moves revisions forward on every change', async () => {
    const before = (await db.listAccounts(DB, null)).revision
    const created = await db.createAccount(DB, { id: 's-rev', book: 'government', name: 'Revisions' })
    expect(created.revision.before).toBe(before)
    expect(created.revision.after).toBeGreaterThan(before)
    expect(created.account!.revision).toBe(created.revision.after)

    const record = await db.createRecord(DB, {
      id: 'rev-1',
      accountId: 's-rev',
      invoiceDate: '2026-01-02',
      invoiceNo: 'X',
      invoiceAmount: 5,
      chequeDate: null,
      chequeNo: '',
      chequeAmount: 0,
      remark: '',
    })
    expect(record.accountRevision).toBe(created.account!.revision)
    expect(record.account!.revision).toBeGreaterThan(created.account!.revision)
    expect(record.months).toEqual({
      book: 'government',
      keys: ['2026-01'],
      rows: [
        expect.objectContaining({ book: 'government', month: '2026-01', invoiced: 5 }),
      ],
    })

    // A remark changes no total but still moves the revision.
    const remark = await db.updateRecord(DB, 'rev-1', { remark: 'hello' })
    expect(remark.revision.before).toBe(record.revision.after)
    expect(remark.account!.revision).toBeGreaterThan(record.account!.revision)
    expect(remark.account!.pendingCount).toBe(1)

    expect(await db.listAccounts(DB, remark.revision.after)).toEqual({ revision: remark.revision.after, unchanged: true })
  })

  it('keeps accounts in their book and records in their account', async () => {
    await db.createAccount(DB, { id: 'k-1', book: 'supplier', name: 'Keeper' })
    await db.createRecord(DB, {
      id: 'k-r',
      accountId: 'k-1',
      invoiceDate: null,
      invoiceNo: '',
      invoiceAmount: 0,
      chequeDate: null,
      chequeNo: '',
      chequeAmount: 0,
      remark: '',
    })
    const stored = await DB.prepare('SELECT book FROM records WHERE id = ?1').bind('k-r').first<{ book: string }>()
    expect(stored!.book).toBe('supplier')
    await expect(DB.prepare(`UPDATE accounts SET book = 'customer' WHERE id = 'k-1'`).run()).rejects.toThrow('cannot move to another book')
    await expect(DB.prepare(`UPDATE records SET book = 'customer' WHERE id = 'k-r'`).run()).rejects.toThrow('cannot move to another account')
    await expect(DB.prepare(`INSERT INTO accounts (id, book, name, created_at, updated_at) VALUES ('k-2', 'vendor', 'X', 0, 0)`).run()).rejects.toThrow('CHECK constraint failed')
  })
})

describe('query plans', () => {
  async function plan(sql: string, ...params: unknown[]): Promise<string> {
    const { results } = await DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>()
    return results.map(r => r.detail).join('\n')
  }

  it('reach records through indexes', async () => {
    const pending = `SELECT invoice_date FROM records WHERE account_id = ?1 AND ${db.PENDING} AND invoice_date IS NOT NULL ORDER BY invoice_date LIMIT 1`
    expect(await plan(pending, 'x')).toMatch(/USING (COVERING )?INDEX records_pending__/)

    const ledger = `SELECT * FROM records WHERE account_id = ?1 AND invoice_date >= ?2 AND invoice_date < ?3
      AND (invoice_date > ?4 OR (invoice_date = ?4 AND rowid > ?5)) ORDER BY invoice_date, rowid LIMIT 10`
    const ledgerPlan = await plan(ledger, 'x', '2026-01-01', '2027-01-01', '', 0)
    expect(ledgerPlan).toMatch(/USING INDEX records_account__\w \(account_id=\? AND invoice_date>\? AND invoice_date<\?\)/)
    expect(ledgerPlan).not.toMatch(/TEMP B-TREE/)

    const latest = `SELECT * FROM records WHERE book = ?1 AND invoice_date IS NOT NULL ORDER BY invoice_date DESC, created_at DESC LIMIT 8`
    expect(await plan(latest, 'supplier')).toMatch(/USING INDEX records_invoice_date__\w \(book=\? AND invoice_date>\?\)/)
    expect(await plan(latest, 'supplier')).not.toMatch(/TEMP B-TREE/)

    const stats = `SELECT account_id, SUM(invoiced) FROM account_months WHERE book = ?1 AND month >= ?2 AND month <= ?3 GROUP BY account_id`
    expect(await plan(stats, 'supplier', '2026-01', '2026-12')).toMatch(/USING INDEX account_months_month__\w \(book=\? AND month>\? AND month<\?\)/)

    // A search reads only the pending rows, never the whole table or the whole book.
    const search = `SELECT id FROM records WHERE +book = ?2 AND ${db.PENDING} AND (
      account_id IN (SELECT id FROM accounts WHERE book = ?2 AND instr(lower(name), ?1) > 0)
      OR instr(lower(invoice_no), ?1) > 0 OR instr(lower(remark), ?1) > 0) LIMIT 10`
    const searchPlan = await plan(search, 'x', 'supplier')
    expect(searchPlan).toMatch(/SCAN records USING (COVERING )?INDEX records_pending__/)
    expect(searchPlan).not.toMatch(/SCAN records\n|SCAN records$/)
  })
})

describe('ledger pages', () => {
  it('walk a scope in pages without gaps or repeats', async () => {
    await db.createAccount(DB, { id: 's-page', book: 'customer', name: 'Pages' })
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
        accountId: 's-page',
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
