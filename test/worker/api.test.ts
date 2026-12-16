import type { LedgerPage, LedgerRecord, Snapshot, Supplier, SuppliersResponse, WriteResult } from '../../shared/types.ts'
import { env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

const ORIGIN = 'https://records.example'
const TOKEN = 'test-token-0123456789'

interface CallOptions {
  method?: string
  json?: unknown
  auth?: boolean
  headers?: Record<string, string>
}

function call(path: string, { method = 'GET', json, auth = true, headers = {} }: CallOptions = {}): Promise<Response> {
  const init = new Headers(headers)
  if (auth)
    init.set('authorization', `Bearer ${TOKEN}`)
  if (json !== undefined)
    init.set('content-type', 'application/json')
  return exports.default.fetch(new Request(`${ORIGIN}/api${path}`, {
    method,
    headers: init,
    body: json === undefined
      ? undefined
      : JSON.stringify(json),
  }))
}

async function body<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>
}

/** Everything stored, read back through the paged export. */
async function snapshot(): Promise<Snapshot> {
  const suppliers: Supplier[] = []
  const records: LedgerRecord[] = []
  let after = 0
  for (;;) {
    const page = await body<{ suppliers?: Supplier[], records: LedgerRecord[], next: number | null }>(await call(`/export?after=${after}`))
    suppliers.push(...page.suppliers ?? [])
    records.push(...page.records)
    if (page.next === null)
      break
    after = page.next
  }
  return { suppliers, records }
}

async function listed(): Promise<Extract<SuppliersResponse, { suppliers: unknown }>> {
  return body(await call('/suppliers'))
}

/** Runs the whole chunked import of a snapshot. */
async function importAll(data: Snapshot, chunk = 2): Promise<Response> {
  const { id } = await body<{ id: string }>(await call('/import', { method: 'POST' }))
  let seq = 0
  for (let i = 0; i < data.suppliers.length; i += chunk) {
    const response = await call(`/import/${id}/suppliers`, {
      method: 'POST',
      json: {
        seq: ++seq,
        suppliers: data.suppliers.slice(i, i + chunk),
      },
    })
    if (!response.ok)
      return response
  }
  for (let i = 0; i < data.records.length; i += chunk) {
    const response = await call(`/import/${id}/records`, {
      method: 'POST',
      json: {
        seq: ++seq,
        records: data.records.slice(i, i + chunk),
      },
    })
    if (!response.ok)
      return response
  }
  return call(`/import/${id}/commit`, {
    method: 'POST',
    json: { suppliers: data.suppliers.length, records: data.records.length },
  })
}

describe('auth', () => {
  it('rejects requests without credentials', async () => {
    const response = await call('/suppliers', { auth: false })
    expect(response.status).toBe(401)
  })

  it('rejects a wrong token', async () => {
    const response = await call('/session', {
      method: 'POST',
      json: { token: 'not-the-token-at-all' },
      auth: false,
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('signs in with the token and accepts the session cookie', async () => {
    const login = await call('/session', {
      method: 'POST',
      json: { token: TOKEN },
      auth: false,
    })
    expect(login.status).toBe(204)
    const cookie = login.headers.get('set-cookie')!
    expect(cookie).toMatch(/^__Host-sr_session=\d+\.[\w-]+; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Strict; Secure$/)

    const data = await call('/suppliers', {
      auth: false,
      headers: { cookie: cookie.split(';')[0]! },
    })
    expect(data.status).toBe(200)
  })

  it('rejects a tampered session cookie', async () => {
    const forged = `__Host-sr_session=${Math.floor(Date.now() / 1000) + 3600}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`
    const response = await call('/suppliers', {
      auth: false,
      headers: { cookie: forged },
    })
    expect(response.status).toBe(401)
  })

  it('refuses cross-origin writes', async () => {
    const response = await call('/suppliers', {
      method: 'POST',
      json: { id: 'x1', name: 'Evil' },
      headers: { origin: 'https://evil.example' },
    })
    expect(response.status).toBe(403)
  })
})

describe('suppliers and records', () => {
  it('creates, edits and deletes, returning what changed', async () => {
    const created = await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-1', name: 'Acme Hardware' },
    })
    expect(created.status).toBe(201)
    const first = await body<WriteResult>(created)
    expect(first.supplier).toMatchObject({
      id: 'sup-1',
      name: 'Acme Hardware',
      recordCount: 0,
      pendingCount: 0,
    })

    // A retried create is harmless but cannot be followed; a different id with the same name (any case) is a conflict.
    const retry = await body<WriteResult>(await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-1', name: 'Acme Hardware' },
    }))
    expect(retry.revision.before).toBe(-1)
    expect((await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-2', name: 'acme hardware' },
    })).status).toBe(409)

    const record = await call('/records', {
      method: 'POST',
      json: {
        id: 'rec-1',
        supplierId: 'sup-1',
        invoiceDate: '2026-03-05',
        invoiceNo: 'INV-001',
        invoiceAmount: 123456,
      },
    })
    expect(record.status).toBe(201)
    const added = await body<WriteResult>(record)
    expect(added.record).toMatchObject({
      id: 'rec-1',
      invoiceAmount: 123456,
      chequeDate: null,
      remark: '',
    })
    expect(added.revision.before).toBe(first.revision.after)
    expect(added.supplierRevision).toBe(first.supplier!.revision)
    expect(added.supplier).toMatchObject({
      recordCount: 1,
      pendingCount: 1,
      pendingAmount: 123456,
      oldestPending: '2026-03-05',
      invoiced: 123456,
    })
    expect(added.months).toEqual({
      keys: ['2026-03'],
      rows: [
        {
          month: '2026-03',
          invoiced: 123456,
          invoiceCount: 1,
          paid: 0,
          chequeCount: 0,
        },
      ],
    })

    const patched = await body<WriteResult>(await call('/records/rec-1', {
      method: 'PATCH',
      json: { chequeDate: '2026-04-01', chequeNo: 'CHQ-9', chequeAmount: 123456 },
    }))
    expect(patched.record).toMatchObject({ invoiceNo: 'INV-001', chequeDate: '2026-04-01', chequeAmount: 123456 })
    expect(patched.supplier).toMatchObject({
      pendingCount: 0,
      pendingAmount: 0,
      oldestPending: null,
      paid: 123456,
      chequeCount: 1,
    })
    expect(patched.months.keys).toEqual(['2026-03', '2026-04'])

    const renamed = await body<WriteResult>(await call('/suppliers/sup-1', {
      method: 'PATCH',
      json: { name: 'Acme Hardware Sdn Bhd' },
    }))
    expect(renamed.supplier!.name).toBe('Acme Hardware Sdn Bhd')

    const list = await listed()
    expect(list.suppliers.map(s => s.name)).toEqual(['Acme Hardware Sdn Bhd'])
    expect(list.months.map(m => m.month)).toEqual(['2026-03', '2026-04'])
    expect(await body(await call(`/suppliers?rev=${list.revision}`))).toEqual({ revision: list.revision, unchanged: true })

    const ledger = await body<LedgerPage>(await call('/suppliers/sup-1/records?year=2026'))
    expect(ledger.records.map(r => r.id)).toEqual(['rec-1'])
    expect(ledger.years).toEqual([2026])
    expect(ledger.revision).toBe(renamed.supplier!.revision)

    const removed = await body<WriteResult>(await call('/records/rec-1', { method: 'DELETE' }))
    expect(removed.supplier).toMatchObject({ recordCount: 0, invoiced: 0, paid: 0 })
    expect(removed.months).toEqual({
      keys: ['2026-03', '2026-04'],
      rows: [],
    })
    expect((await call('/records/rec-1', {
      method: 'PATCH',
      json: { remark: 'x' },
    })).status).toBe(404)

    await call('/records', {
      method: 'POST',
      json: { id: 'rec-2', supplierId: 'sup-1' },
    })
    const gone = await body<WriteResult>(await call('/suppliers/sup-1', { method: 'DELETE' }))
    expect(gone.supplier).toBeNull()
    const data = await snapshot()
    expect(data.suppliers).toHaveLength(0)
    expect(data.records).toHaveLength(0)
    expect((await call('/suppliers/sup-1/records')).status).toBe(404)
  })

  it('validates input', async () => {
    await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-v', name: 'Validator' },
    })
    const badDate = await call('/records', {
      method: 'POST',
      json: { id: 'rec-v', supplierId: 'sup-v', invoiceDate: '2026-02-30' },
    })
    expect(badDate.status).toBe(400)
    expect(((await badDate.json()) as { error: string }).error).toContain('invoiceDate')

    const fraction = await call('/records', {
      method: 'POST',
      json: { id: 'rec-v', supplierId: 'sup-v', invoiceAmount: 12.5 },
    })
    expect(fraction.status).toBe(400)

    const orphan = await call('/records', {
      method: 'POST',
      json: { id: 'rec-o', supplierId: 'missing' },
    })
    expect(orphan.status).toBe(404)
    expect((await snapshot()).records).toHaveLength(0)

    const empty = await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-e', name: '   ' },
    })
    expect(empty.status).toBe(400)

    expect((await call('/suppliers/sup-v/records?year=26')).status).toBe(400)
    expect((await call('/suppliers/sup-v/records?from=2026-13-01')).status).toBe(400)
    expect((await call('/suppliers/sup-v/records?cursor=nope')).status).toBe(400)
    expect((await call('/stats?metric=invoiced&from=2026&to=2026-12')).status).toBe(400)
    expect((await call('/pending?suppliers=nope')).status).toBe(400)

    const notJson = await exports.default.fetch(new Request(`${ORIGIN}/api/suppliers`, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'text/plain' },
      body: 'name=x',
    }))
    expect(notJson.status).toBe(415)
  })
})

describe('import', () => {
  const now = Date.now()
  const supplier = (id: string, name: string): Supplier => ({
    id,
    name,
    createdAt: now,
    updatedAt: now,
  })
  const record = (id: string, supplierId: string, extra: Partial<LedgerRecord> = {}): LedgerRecord => ({
    id,
    supplierId,
    invoiceDate: '2025-12-01',
    invoiceNo: id,
    invoiceAmount: 1000,
    chequeDate: null,
    chequeNo: '',
    chequeAmount: 0,
    remark: '',
    createdAt: now,
    updatedAt: now,
    ...extra,
  })
  const file: Snapshot = {
    suppliers: [
      supplier('a', 'Alpha'),
      supplier('b', 'Beta'),
      supplier('c', 'Gamma'),
    ],
    records: [
      record('r1', 'a'),
      record('r2', 'a', { chequeDate: '2026-01-02', chequeAmount: 1000 }),
      record('r3', 'b', { invoiceDate: '2025-11-30' }),
      record('r4', 'b', { invoiceDate: null, invoiceNo: '', invoiceAmount: 0 }),
      record('r5', 'c', { invoiceDate: '2026-02-01', invoiceAmount: 700 }),
    ],
  }

  async function schema(): Promise<string[]> {
    const { results } = await env.DB.prepare(`SELECT type, name, sql FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name`).all<{ type: string, name: string, sql: string }>()
    // Index names alternate between __a and __b; table names come back quoted after a rename.
    return results.map(r => `${r.type} ${r.name.replace(/__[ab]$/, '')}: ${r.sql.replace(/__[ab]\b/g, '').replace(/"(\w+)"/g, '$1')}`)
  }

  it('replaces all data in one go, with totals', async () => {
    await call('/suppliers', {
      method: 'POST',
      json: { id: 'old', name: 'Old Supplier' },
    })
    const original = await schema()
    const response = await importAll(file)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ suppliers: 3, records: 5 })

    const data = await snapshot()
    expect(data.suppliers.map(s => s.name)).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(data.records.map(r => r.id).sort()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])

    const list = await listed()
    expect(list.suppliers.map(s => [
      s.id,
      s.recordCount,
      s.pendingCount,
      s.pendingAmount,
      s.oldestPending,
      s.invoiced,
      s.paid,
    ])).toEqual([
      [
        'a',
        2,
        1,
        1000,
        '2025-12-01',
        2000,
        1000,
      ],
      ['b', 2, 1, 1000, '2025-11-30', 1000, 0],
      ['c', 1, 1, 700, '2026-02-01', 700, 0],
    ])
    expect(new Set(list.suppliers.map(s => s.revision))).toEqual(new Set([list.revision]))
    expect(list.months).toEqual([
      {
        month: '2025-11',
        invoiced: 1000,
        invoiceCount: 1,
        paid: 0,
        chequeCount: 0,
      },
      {
        month: '2025-12',
        invoiced: 2000,
        invoiceCount: 2,
        paid: 0,
        chequeCount: 0,
      },
      {
        month: '2026-01',
        invoiced: 0,
        invoiceCount: 0,
        paid: 1000,
        chequeCount: 1,
      },
      {
        month: '2026-02',
        invoiced: 700,
        invoiceCount: 1,
        paid: 0,
        chequeCount: 0,
      },
    ])

    // The swapped-in tables are the same as the migration made them, triggers included.
    expect(await schema()).toEqual(original)
    const edit = await body<WriteResult>(await call('/records/r5', {
      method: 'PATCH',
      json: { chequeDate: '2026-02-03', chequeAmount: 700 },
    }))
    expect(edit.supplier).toMatchObject({ pendingCount: 0, paid: 700, oldestPending: null })

    // A second import swaps the other way round.
    expect((await importAll({
      suppliers: [
        supplier('z', 'Zed'),
      ],
      records: [],
    })).status).toBe(200)
    expect(await schema()).toEqual(original)
    expect((await listed()).months).toEqual([])
  })

  it('applies a retried chunk once', async () => {
    const { id } = await body<{ id: string }>(await call('/import', { method: 'POST' }))
    const suppliers = { seq: 1, suppliers: file.suppliers }
    expect((await call(`/import/${id}/suppliers`, { method: 'POST', json: suppliers })).status).toBe(204)
    expect((await call(`/import/${id}/suppliers`, { method: 'POST', json: suppliers })).status).toBe(204)
    const records = { seq: 2, records: file.records }
    expect((await call(`/import/${id}/records`, { method: 'POST', json: records })).status).toBe(204)
    expect((await call(`/import/${id}/records`, { method: 'POST', json: records })).status).toBe(204)
    // Skipping a chunk number means one went missing.
    expect((await call(`/import/${id}/records`, {
      method: 'POST',
      json: {
        seq: 4,
        records: [
          record('r9', 'a'),
        ],
      },
    })).status).toBe(409)
    const commit = await call(`/import/${id}/commit`, {
      method: 'POST',
      json: { suppliers: 3, records: 5 },
    })
    expect(commit.status).toBe(200)
    expect((await snapshot()).records).toHaveLength(5)
    // A finished import takes no more chunks.
    expect((await call(`/import/${id}/records`, {
      method: 'POST',
      json: {
        seq: 3,
        records: [
          record('r9', 'a'),
        ],
      },
    })).status).toBe(409)
  })

  it('rejects inconsistent files and keeps existing data', async () => {
    const before = await snapshot()
    const orphan = await importAll({
      suppliers: [
        supplier('a', 'Alpha'),
      ],
      records: [
        record('r9', 'nope'),
      ],
    })
    expect(orphan.status).toBe(400)
    expect(((await orphan.json()) as { error: string }).error).toBe('Record r9 belongs to an unknown supplier.')

    const sameName = await importAll({
      suppliers: [
        supplier('a', 'Alpha'),
        supplier('b', 'ALPHA'),
      ],
      records: [],
    })
    expect(sameName.status).toBe(400)

    const duplicate = await importAll({
      suppliers: [
        supplier('a', 'Alpha'),
      ],
      records: [
        record('r1', 'a'),
        record('r2', 'a'),
        record('r1', 'a'),
      ],
    })
    expect(duplicate.status).toBe(400)
    expect(((await duplicate.json()) as { error: string }).error).toBe('Duplicate record id r1.')

    // Committing with chunks missing changes nothing.
    const { id } = await body<{ id: string }>(await call('/import', { method: 'POST' }))
    await call(`/import/${id}/suppliers`, {
      method: 'POST',
      json: {
        seq: 1,
        suppliers: [
          supplier('a', 'Alpha'),
        ],
      },
    })
    expect((await call(`/import/${id}/commit`, {
      method: 'POST',
      json: { suppliers: 1, records: 2 },
    })).status).toBe(400)
    expect((await call(`/import/${id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await call(`/import/${id}/commit`, {
      method: 'POST',
      json: { suppliers: 1, records: 0 },
    })).status).toBe(409)

    expect(await snapshot()).toEqual(before)
  })
})

describe('views across suppliers', () => {
  it('serves pending, latest, statistics and export pages', async () => {
    const now = Date.now()
    const suppliers = [0, 1, 2].map(i => ({
      id: `v${i}`,
      name: `View ${i}`,
      createdAt: now,
      updatedAt: now,
    }))
    const records: LedgerRecord[] = []
    for (let i = 0; i < 12; i++) {
      records.push({
        id: `vr${String(i).padStart(2, '0')}`,
        supplierId: `v${i % 3}`,
        invoiceDate: `2026-0${1 + (i % 6)}-1${i % 10}`,
        invoiceNo: `NO-${i}`,
        invoiceAmount: 100 * (i + 1),
        chequeDate: i % 4 === 0
          ? '2026-07-01'
          : null,
        chequeNo: '',
        chequeAmount: i % 4 === 0
          ? 100 * (i + 1)
          : 0,
        remark: i === 5
          ? 'Needs a Look'
          : '',
        createdAt: now + i,
        updatedAt: now + i,
      })
    }
    expect((await importAll({ suppliers, records }, 5)).status).toBe(200)

    const pending = await body<{ records: LedgerRecord[] }>(await call(`/pending?suppliers=${encodeURIComponent(JSON.stringify(['v0', 'v2']))}`))
    // Oldest invoice first within each supplier.
    expect(pending.records.map(r => r.id)).toEqual([
      'vr06',
      'vr03',
      'vr09',
      'vr02',
      'vr11',
      'vr05',
    ])

    const search = await body<{ records: LedgerRecord[], truncated: boolean }>(await call('/pending?q=look'))
    expect(search).toEqual({
      records: [
        expect.objectContaining({ id: 'vr05' }),
      ],
      truncated: false,
    })
    const byName = await body<{ records: LedgerRecord[] }>(await call('/pending?q=VIEW 1'))
    expect(byName.records.map(r => r.id).sort()).toEqual(['vr01', 'vr07', 'vr10'])

    const latest = await body<{ records: LedgerRecord[] }>(await call('/latest'))
    expect(latest.records.map(r => r.invoiceDate)).toEqual([
      '2026-06-15',
      '2026-06-11',
      '2026-05-14',
      '2026-05-10',
      '2026-04-19',
      '2026-04-13',
      '2026-03-18',
      '2026-03-12',
    ])

    const stats = await body<{ rows: { supplierId: string, amount: number, count: number }[] }>(await call('/stats?metric=invoiced&from=2026-01&to=2026-03'))
    expect(stats.rows.sort((a, b) => a.supplierId.localeCompare(b.supplierId))).toEqual([
      { supplierId: 'v0', amount: 100 + 700, count: 2 },
      { supplierId: 'v1', amount: 200 + 800, count: 2 },
      { supplierId: 'v2', amount: 300 + 900, count: 2 },
    ])
    const paid = await body<{ rows: unknown[] }>(await call('/stats?metric=paid&from=2026-07&to=2026-07'))
    expect(paid.rows).toHaveLength(3)

    const data = await snapshot()
    expect(data.suppliers).toHaveLength(3)
    expect(data.records.map(r => r.id).sort()).toEqual(records.map(r => r.id))
  })
})
