import type { Book } from '../../shared/books.ts'
import type { Account, AccountsResponse, LedgerPage, LedgerRecord, Snapshot, WriteResult } from '../../shared/types.ts'
import { createExecutionContext, env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tokenProblem } from '../../server/auth.ts'
import worker from '../../server/index.ts'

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
  const accounts: Account[] = []
  const records: LedgerRecord[] = []
  let after = 0
  for (;;) {
    const page = await body<{ accounts?: Account[], records: LedgerRecord[], next: number | null }>(await call(`/export?after=${after}`))
    accounts.push(...page.accounts ?? [])
    records.push(...page.records)
    if (page.next === null)
      break
    after = page.next
  }
  return { accounts, records }
}

async function listed(): Promise<Extract<AccountsResponse, { accounts: unknown }>> {
  return body(await call('/accounts'))
}

/** Runs the whole chunked import of a snapshot, replacing `book` or, by default, every book. */
async function importAll(data: Snapshot, chunk = 2, book: Book | null = null): Promise<Response> {
  const { id } = await body<{ id: string }>(await call('/import', {
    method: 'POST',
    json: { book },
  }))
  let seq = 0
  for (let i = 0; i < data.accounts.length; i += chunk) {
    const response = await call(`/import/${id}/accounts`, {
      method: 'POST',
      json: {
        seq: ++seq,
        accounts: data.accounts.slice(i, i + chunk),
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
    json: { accounts: data.accounts.length, records: data.records.length },
  })
}

describe('auth', () => {
  it('accepts a token of any length, but not an empty one', () => {
    expect(tokenProblem('abc')).toBeNull()
    expect(tokenProblem('')).toBe('The AUTH_TOKEN secret is not set on the server.')
    expect(tokenProblem(undefined)).toBe('The AUTH_TOKEN secret is not set on the server.')
  })

  it('rejects requests without credentials', async () => {
    const response = await call('/accounts', { auth: false })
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

    const data = await call('/accounts', {
      auth: false,
      headers: { cookie: cookie.split(';')[0]! },
    })
    expect(data.status).toBe(200)
  })

  it('rejects a tampered session cookie', async () => {
    const forged = `__Host-sr_session=${Math.floor(Date.now() / 1000) + 3600}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`
    const response = await call('/accounts', {
      auth: false,
      headers: { cookie: forged },
    })
    expect(response.status).toBe(401)
  })

  it('refuses cross-origin writes', async () => {
    const response = await call('/accounts', {
      method: 'POST',
      json: { id: 'x1', name: 'Evil' },
      headers: { origin: 'https://evil.example' },
    })
    expect(response.status).toBe(403)
  })
})

describe('accounts and records', () => {
  it('creates, edits and deletes, returning what changed', async () => {
    const created = await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-1', book: 'supplier', name: 'Acme Hardware' },
    })
    expect(created.status).toBe(201)
    const first = await body<WriteResult>(created)
    expect(first.account).toMatchObject({
      id: 'sup-1',
      book: 'supplier',
      name: 'Acme Hardware',
      recordCount: 0,
      pendingCount: 0,
    })

    // A retried create is harmless but cannot be followed; a different id with the same name (any case) is a conflict.
    const retry = await body<WriteResult>(await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-1', book: 'supplier', name: 'Acme Hardware' },
    }))
    expect(retry.revision.before).toBe(-1)
    const taken = await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-2', book: 'supplier', name: 'acme hardware' },
    })
    expect(taken.status).toBe(409)
    expect(((await taken.json()) as { error: string }).error).toBe('A supplier named "Acme Hardware" already exists.')

    const record = await call('/records', {
      method: 'POST',
      json: {
        id: 'rec-1',
        accountId: 'sup-1',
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
    expect(added.accountRevision).toBe(first.account!.revision)
    expect(added.account).toMatchObject({
      recordCount: 1,
      pendingCount: 1,
      pendingAmount: 123456,
      oldestPending: '2026-03-05',
      invoiced: 123456,
    })
    expect(added.months).toEqual({
      book: 'supplier',
      keys: ['2026-03'],
      rows: [
        {
          book: 'supplier',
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
    expect(patched.account).toMatchObject({
      pendingCount: 0,
      pendingAmount: 0,
      oldestPending: null,
      paid: 123456,
      chequeCount: 1,
    })
    expect(patched.months.keys).toEqual(['2026-03', '2026-04'])

    const renamed = await body<WriteResult>(await call('/accounts/sup-1', {
      method: 'PATCH',
      json: { name: 'Acme Hardware Sdn Bhd' },
    }))
    expect(renamed.account!.name).toBe('Acme Hardware Sdn Bhd')

    const list = await listed()
    expect(list.accounts.map(a => a.name)).toEqual(['Acme Hardware Sdn Bhd'])
    expect(list.months.map(m => m.month)).toEqual(['2026-03', '2026-04'])
    expect(await body(await call(`/accounts?rev=${list.revision}`))).toEqual({ revision: list.revision, unchanged: true })

    const ledger = await body<LedgerPage>(await call('/accounts/sup-1/records?year=2026'))
    expect(ledger.records.map(r => r.id)).toEqual(['rec-1'])
    expect(ledger.years).toEqual([2026])
    expect(ledger.revision).toBe(renamed.account!.revision)

    const removed = await body<WriteResult>(await call('/records/rec-1', { method: 'DELETE' }))
    expect(removed.account).toMatchObject({ recordCount: 0, invoiced: 0, paid: 0 })
    expect(removed.months).toEqual({
      book: 'supplier',
      keys: ['2026-03', '2026-04'],
      rows: [],
    })
    expect((await call('/records/rec-1', {
      method: 'PATCH',
      json: { remark: 'x' },
    })).status).toBe(404)

    await call('/records', {
      method: 'POST',
      json: { id: 'rec-2', accountId: 'sup-1' },
    })
    const gone = await body<WriteResult>(await call('/accounts/sup-1', { method: 'DELETE' }))
    expect(gone.account).toBeNull()
    expect(gone.months).toEqual({ book: 'supplier', keys: null, rows: [] })
    const data = await snapshot()
    expect(data.accounts).toHaveLength(0)
    expect(data.records).toHaveLength(0)
    expect((await call('/accounts/sup-1/records')).status).toBe(404)
    // Deleting again is a retry that already went through.
    expect((await body<WriteResult>(await call('/accounts/sup-1', { method: 'DELETE' }))).revision.before).toBe(-1)
  })

  it('keeps names apart per book', async () => {
    for (const [id, book] of [
      ['n-s', 'supplier'],
      ['n-c', 'customer'],
      ['n-g', 'government'],
    ] as const) {
      const response = await call('/accounts', {
        method: 'POST',
        json: { id, book, name: 'Same Name' },
      })
      expect(response.status).toBe(201)
    }
    const taken = await call('/accounts', {
      method: 'POST',
      json: { id: 'n-c2', book: 'customer', name: 'SAME NAME' },
    })
    expect(taken.status).toBe(409)
    expect(((await taken.json()) as { error: string }).error).toBe('A customer named "Same Name" already exists.')
    // Spacing and punctuation make no new name either.
    const alike = await call('/accounts', {
      method: 'POST',
      json: { id: 'n-c3', book: 'customer', name: ' same-name. ' },
    })
    expect(alike.status).toBe(409)
    const spaced = await call('/accounts/n-s', {
      method: 'PATCH',
      json: { name: '  Same   Name  Too ' },
    })
    expect((await body<WriteResult>(spaced)).account!.name).toBe('Same Name Too')
    expect((await call('/accounts/n-g', {
      method: 'PATCH',
      json: { name: 'same name' },
    })).status).toBe(200)

    const list = await listed()
    expect(list.accounts.filter(a => a.id.startsWith('n-')).map(a => [a.book, a.name])).toEqual([
      ['customer', 'Same Name'],
      ['government', 'same name'],
      ['supplier', 'Same Name Too'],
    ])
    await Promise.all(['n-s', 'n-c', 'n-g'].map(id => call(`/accounts/${id}`, { method: 'DELETE' })))
  })

  it('merges two accounts of a book into one', async () => {
    for (const [id, book, name] of [
      ['g-a', 'supplier', 'Ah Seng Electrical'],
      ['g-b', 'supplier', 'AS Electrical'],
      ['g-c', 'customer', 'Ah Seng Electrical'],
      ['g-d', 'supplier', 'Other'],
    ] as const) {
      expect((await call('/accounts', {
        method: 'POST',
        json: { id, book, name },
      })).status).toBe(201)
    }
    const records = [
      {
        id: 'g-1',
        accountId: 'g-a',
        invoiceDate: '2025-01-15',
        invoiceNo: 'I1',
        invoiceAmount: 100,
      },
      {
        id: 'g-2',
        accountId: 'g-a',
        invoiceDate: '2025-02-01',
        invoiceAmount: 50,
        chequeDate: '2025-02-10',
        chequeAmount: 50,
      },
      {
        id: 'g-3',
        accountId: 'g-b',
        invoiceDate: '2024-12-31',
        invoiceNo: 'I2',
        invoiceAmount: 30,
      },
      {
        id: 'g-4',
        accountId: 'g-b',
        invoiceDate: '2025-01-20',
        invoiceAmount: 70,
        chequeDate: '2025-01-25',
        chequeAmount: 70,
      },
    ]
    for (const record of records)
      expect((await call('/records', { method: 'POST', json: record })).status).toBe(201)

    const refused = [
      [
        { into: 'g-a' },
        'g-a',
        400,
      ],
      [
        { into: 'g-c' },
        'g-b',
        400,
      ],
      [
        { into: 'g-missing' },
        'g-b',
        404,
      ],
      [
        { into: 'g-a', name: 'other' },
        'g-b',
        409,
      ],
      [
        { into: 'g-a', name: '  ' },
        'g-b',
        400,
      ],
    ] as const
    for (const [json, from, status] of refused)
      expect((await call(`/accounts/${from}/merge`, { method: 'POST', json })).status).toBe(status)

    const merged = await call('/accounts/g-b/merge', {
      method: 'POST',
      json: { into: 'g-a', name: 'AS Electrical' },
    })
    expect(merged.status).toBe(200)
    const result = await body<WriteResult>(merged)
    expect(result.account).toMatchObject({
      id: 'g-a',
      name: 'AS Electrical',
      recordCount: 4,
      pendingCount: 2,
      pendingAmount: 130,
      oldestPending: '2024-12-31',
      invoiced: 250,
      invoiceCount: 4,
      paid: 120,
      chequeCount: 2,
    })
    expect(result.revision.after).toBeGreaterThan(result.revision.before)

    const list = await listed()
    expect(list.accounts.some(a => a.id === 'g-b')).toBe(false)
    const ledger = await body<LedgerPage>(await call('/accounts/g-a/records?year=all'))
    expect(ledger.records.map(r => r.id).sort()).toEqual(['g-1', 'g-2', 'g-3', 'g-4'])
    expect(ledger.years).toEqual([2025, 2024])
    expect(ledger.revision).toBe(result.account!.revision)

    // A retry of a merge that went through changes nothing more.
    const retry = await call('/accounts/g-b/merge', {
      method: 'POST',
      json: { into: 'g-a', name: 'AS Electrical' },
    })
    expect(retry.status).toBe(200)
    expect((await body<WriteResult>(retry)).revision.before).toBe(-1)

    await Promise.all(['g-a', 'g-c', 'g-d'].map(id => call(`/accounts/${id}`, { method: 'DELETE' })))
  })

  it('validates input', async () => {
    await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-v', book: 'supplier', name: 'Validator' },
    })
    const noBook = await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-nb', name: 'No book' },
    })
    expect(noBook.status).toBe(400)
    expect((await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-nb', book: 'vendor', name: 'Wrong book' },
    })).status).toBe(400)
    const badDate = await call('/records', {
      method: 'POST',
      json: { id: 'rec-v', accountId: 'sup-v', invoiceDate: '2026-02-30' },
    })
    expect(badDate.status).toBe(400)
    expect(((await badDate.json()) as { error: string }).error).toContain('invoiceDate')

    const fraction = await call('/records', {
      method: 'POST',
      json: { id: 'rec-v', accountId: 'sup-v', invoiceAmount: 12.5 },
    })
    expect(fraction.status).toBe(400)

    const orphan = await call('/records', {
      method: 'POST',
      json: { id: 'rec-o', accountId: 'missing' },
    })
    expect(orphan.status).toBe(404)
    expect((await snapshot()).records).toHaveLength(0)

    const empty = await call('/accounts', {
      method: 'POST',
      json: { id: 'sup-e', book: 'supplier', name: '   ' },
    })
    expect(empty.status).toBe(400)

    expect((await call('/accounts/sup-v/records?year=26')).status).toBe(400)
    expect((await call('/accounts/sup-v/records?from=2026-13-01')).status).toBe(400)
    expect((await call('/accounts/sup-v/records?cursor=nope')).status).toBe(400)
    expect((await call('/stats?book=supplier&metric=invoiced&from=2026&to=2026-12')).status).toBe(400)
    expect((await call('/stats?metric=invoiced&from=2026-01&to=2026-12')).status).toBe(400)
    expect((await call('/latest')).status).toBe(400)
    expect((await call('/pending?q=x')).status).toBe(400)
    expect((await call('/pending?accounts=nope')).status).toBe(400)
    expect((await call('/import', {
      method: 'POST',
      json: { book: 'vendor' },
    })).status).toBe(400)

    const notJson = await exports.default.fetch(new Request(`${ORIGIN}/api/accounts`, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'text/plain' },
      body: 'name=x',
    }))
    expect(notJson.status).toBe(415)
  })
})

describe('import', () => {
  const now = Date.now()
  const account = (id: string, name: string, book: Book = 'supplier'): Account => ({
    id,
    book,
    name,
    createdAt: now,
    updatedAt: now,
  })
  const record = (id: string, accountId: string, extra: Partial<LedgerRecord> = {}): LedgerRecord => ({
    id,
    accountId,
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
    accounts: [
      account('a', 'Alpha'),
      account('b', 'Beta'),
      account('c', 'Gamma'),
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
    await call('/accounts', {
      method: 'POST',
      json: { id: 'old', book: 'customer', name: 'Old Customer' },
    })
    const original = await schema()
    const response = await importAll(file)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accounts: 3, records: 5 })

    const data = await snapshot()
    expect(data.accounts.map(a => a.name)).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(data.records.map(r => r.id).sort()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])

    const list = await listed()
    expect(list.accounts.map(s => [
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
    expect(new Set(list.accounts.map(a => a.revision))).toEqual(new Set([list.revision]))
    expect(list.months).toEqual([
      {
        book: 'supplier',
        month: '2025-11',
        invoiced: 1000,
        invoiceCount: 1,
        paid: 0,
        chequeCount: 0,
      },
      {
        book: 'supplier',
        month: '2025-12',
        invoiced: 2000,
        invoiceCount: 2,
        paid: 0,
        chequeCount: 0,
      },
      {
        book: 'supplier',
        month: '2026-01',
        invoiced: 0,
        invoiceCount: 0,
        paid: 1000,
        chequeCount: 1,
      },
      {
        book: 'supplier',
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
    expect(edit.account).toMatchObject({ pendingCount: 0, paid: 700, oldestPending: null })

    // A second import swaps the other way round.
    expect((await importAll({
      accounts: [
        account('z', 'Zed'),
      ],
      records: [],
    })).status).toBe(200)
    expect(await schema()).toEqual(original)
    expect((await listed()).months).toEqual([])
  })

  it('applies a retried chunk once', async () => {
    const { id } = await body<{ id: string }>(await call('/import', { method: 'POST', json: {} }))
    const accounts = { seq: 1, accounts: file.accounts }
    expect((await call(`/import/${id}/accounts`, { method: 'POST', json: accounts })).status).toBe(204)
    expect((await call(`/import/${id}/accounts`, { method: 'POST', json: accounts })).status).toBe(204)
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
      json: { accounts: 3, records: 5 },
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
      accounts: [
        account('a', 'Alpha'),
      ],
      records: [
        record('r9', 'nope'),
      ],
    })
    expect(orphan.status).toBe(400)
    expect(((await orphan.json()) as { error: string }).error).toBe('Record r9 belongs to an unknown account.')

    const sameName = await importAll({
      accounts: [
        account('a', 'Alpha'),
        account('b', 'ALPHA'),
      ],
      records: [],
    })
    expect(sameName.status).toBe(400)
    expect(((await sameName.json()) as { error: string }).error).toBe('Two accounts in the same book have the same name.')
    // The same name in two books is fine.
    const twoBooks = await importAll({
      accounts: [
        account('a', 'Alpha'),
        account('b', 'ALPHA', 'customer'),
      ],
      records: [],
    }, 2, null)
    expect(twoBooks.status).toBe(200)
    const restored = await importAll(before)
    expect(restored.status).toBe(200)

    const duplicate = await importAll({
      accounts: [
        account('a', 'Alpha'),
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
    const { id } = await body<{ id: string }>(await call('/import', { method: 'POST', json: {} }))
    await call(`/import/${id}/accounts`, {
      method: 'POST',
      json: {
        seq: 1,
        accounts: [
          account('a', 'Alpha'),
        ],
      },
    })
    expect((await call(`/import/${id}/commit`, {
      method: 'POST',
      json: { accounts: 1, records: 2 },
    })).status).toBe(400)
    expect((await call(`/import/${id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await call(`/import/${id}/commit`, {
      method: 'POST',
      json: { accounts: 1, records: 0 },
    })).status).toBe(409)

    expect(await snapshot()).toEqual(before)
  })

  it('replaces one book and leaves the others alone', async () => {
    expect((await importAll({
      accounts: [
        account('s1', 'Supplier One'),
        account('c1', 'Customer One', 'customer'),
        account('g1', 'Office', 'government'),
      ],
      records: [
        record('rs1', 's1', { invoiceDate: '2026-01-05', invoiceAmount: 100 }),
        record('rc1', 'c1', { invoiceDate: '2026-01-06', invoiceAmount: 200 }),
        record('rg1', 'g1', { invoiceDate: '2026-01-07', invoiceAmount: 300 }),
      ],
    })).status).toBe(200)
    // An edit to another book while the file is being staged must survive the commit.
    const { id } = await body<{ id: string }>(await call('/import', {
      method: 'POST',
      json: { book: 'customer' },
    }))
    const wrongBook = await call(`/import/${id}/accounts`, {
      method: 'POST',
      json: {
        seq: 1,
        accounts: [
          account('c9', 'Elsewhere', 'supplier'),
        ],
      },
    })
    expect(wrongBook.status).toBe(400)
    expect((await call(`/import/${id}/accounts`, {
      method: 'POST',
      json: {
        seq: 1,
        accounts: [
          account('c2', 'Customer Two', 'customer'),
          account('c3', 'Customer One', 'customer'),
        ],
      },
    })).status).toBe(204)
    expect((await call(`/import/${id}/records`, {
      method: 'POST',
      json: {
        seq: 2,
        records: [
          record('rc2', 'c2', { invoiceDate: '2026-02-01', invoiceAmount: 50 }),
          record('rc3', 'c3', {
            invoiceDate: null,
            invoiceAmount: 70,
            chequeDate: '2026-03-01',
            chequeAmount: 70,
          }),
          record('rc4', 'c3', { invoiceDate: '2026-01-06', invoiceAmount: 30 }),
        ],
      },
    })).status).toBe(204)
    await call('/records/rs1', {
      method: 'PATCH',
      json: { remark: 'edited meanwhile' },
    })
    const commit = await call(`/import/${id}/commit`, {
      method: 'POST',
      json: { accounts: 2, records: 3 },
    })
    expect(commit.status).toBe(200)

    const list = await listed()
    expect(list.accounts.map(a => [
      a.id,
      a.book,
      a.recordCount,
      a.pendingCount,
      a.invoiced,
      a.paid,
    ])).toEqual([
      // rc3 has no invoice date, so only rc4 counts as invoiced.
      ['c3', 'customer', 2, 1, 30, 70],
      ['c2', 'customer', 1, 1, 50, 0],
      ['g1', 'government', 1, 1, 300, 0],
      ['s1', 'supplier', 1, 1, 100, 0],
    ])
    expect(new Set(list.accounts.filter(a => a.book === 'customer').map(a => a.revision))).toEqual(new Set([list.revision]))
    expect(list.months.map(m => [m.book, m.month, m.invoiced, m.paid])).toEqual([
      ['customer', '2026-01', 30, 0],
      ['customer', '2026-02', 50, 0],
      ['customer', '2026-03', 0, 70],
      ['government', '2026-01', 300, 0],
      ['supplier', '2026-01', 100, 0],
    ])
    const data = await snapshot()
    expect(data.records.find(r => r.id === 'rs1')!.remark).toBe('edited meanwhile')
    expect(data.records.map(r => r.id).sort()).toEqual(['rc2', 'rc3', 'rc4', 'rg1', 'rs1'])

    // The replaced book takes edits as before.
    const edit = await body<WriteResult>(await call('/records/rc2', {
      method: 'PATCH',
      json: { chequeDate: '2026-02-10', chequeAmount: 50 },
    }))
    expect(edit.account).toMatchObject({ pendingCount: 0, paid: 50 })
    expect(edit.months.book).toBe('customer')

    // Ids that another book already uses change nothing.
    const before = await snapshot()
    const clash = await importAll({
      accounts: [
        account('g1', 'Taken id', 'customer'),
      ],
      records: [],
    }, 2, 'customer')
    expect(clash.status).toBe(409)
    expect(await snapshot()).toEqual(before)
  })
})

describe('views across a book', () => {
  it('serves pending, latest, statistics and export pages', async () => {
    const now = Date.now()
    const accounts: Account[] = [0, 1, 2].map(i => ({
      id: `v${i}`,
      book: 'supplier',
      name: `View ${i}`,
      createdAt: now,
      updatedAt: now,
    }))
    // A customer with the same kind of records, which no supplier view may show.
    accounts.push({
      id: 'cv',
      book: 'customer',
      name: 'View Customer',
      createdAt: now,
      updatedAt: now,
    })
    const records: LedgerRecord[] = []
    for (let i = 0; i < 12; i++) {
      records.push({
        id: `vr${String(i).padStart(2, '0')}`,
        accountId: `v${i % 3}`,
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
    records.push({
      id: 'cvr',
      accountId: 'cv',
      invoiceDate: '2026-12-01',
      invoiceNo: 'CUST-1',
      invoiceAmount: 999,
      chequeDate: null,
      chequeNo: '',
      chequeAmount: 0,
      remark: 'needs a look too',
      createdAt: now,
      updatedAt: now,
    })
    expect((await importAll({ accounts, records }, 5)).status).toBe(200)

    const pending = await body<{ records: LedgerRecord[] }>(await call(`/pending?accounts=${encodeURIComponent(JSON.stringify(['v0', 'v2']))}`))
    // Oldest invoice first within each account.
    expect(pending.records.map(r => r.id)).toEqual([
      'vr06',
      'vr03',
      'vr09',
      'vr02',
      'vr11',
      'vr05',
    ])

    const search = await body<{ records: LedgerRecord[], truncated: boolean }>(await call('/pending?book=supplier&q=look'))
    expect(search).toEqual({
      records: [
        expect.objectContaining({ id: 'vr05' }),
      ],
      truncated: false,
    })
    const byName = await body<{ records: LedgerRecord[] }>(await call('/pending?book=supplier&q=VIEW 1'))
    expect(byName.records.map(r => r.id).sort()).toEqual(['vr01', 'vr07', 'vr10'])
    const customers = await body<{ records: LedgerRecord[] }>(await call('/pending?book=customer&q=view'))
    expect(customers.records.map(r => r.id)).toEqual(['cvr'])
    expect((await body<{ records: LedgerRecord[] }>(await call('/pending?book=government&q=view'))).records).toEqual([])

    const latest = await body<{ records: LedgerRecord[] }>(await call('/latest?book=supplier'))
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

    expect((await body<{ records: LedgerRecord[] }>(await call('/latest?book=customer'))).records.map(r => r.id)).toEqual(['cvr'])

    const stats = await body<{ rows: { accountId: string, amount: number, count: number }[] }>(await call('/stats?book=supplier&metric=invoiced&from=2026-01&to=2026-03'))
    expect(stats.rows.sort((a, b) => a.accountId.localeCompare(b.accountId))).toEqual([
      { accountId: 'v0', amount: 100 + 700, count: 2 },
      { accountId: 'v1', amount: 200 + 800, count: 2 },
      { accountId: 'v2', amount: 300 + 900, count: 2 },
    ])
    const paid = await body<{ rows: unknown[] }>(await call('/stats?book=supplier&metric=paid&from=2026-07&to=2026-07'))
    expect(paid.rows).toHaveLength(3)
    const customerStats = await body<{ rows: unknown[] }>(await call('/stats?book=customer&metric=invoiced&from=2026-01&to=2026-12'))
    expect(customerStats.rows).toEqual([
      { accountId: 'cv', amount: 999, count: 1 },
    ])

    const data = await snapshot()
    expect(data.accounts).toHaveLength(4)
    expect(data.records.map(r => r.id).sort()).toEqual(records.map(r => r.id).sort())
  })
})

describe('a database without its tables', () => {
  // Every statement fails as D1 does when the migrations were never applied.
  const unmigrated = {
    prepare: () => env.DB.prepare('SELECT * FROM table_from_a_later_migration'),
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
  } as unknown as D1Database

  function callWith(DB: D1Database, origin = ORIGIN): Promise<Response> {
    return worker.fetch(new Request(`${origin}/api/accounts`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }), { ...env, DB }, createExecutionContext())
  }

  // The server logs each failure; keep the test output clean.
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['https://records.example', 'pnpm db:migrate:remote'],
    ['http://localhost:5173', 'pnpm db:migrate:local'],
  ])('tells %s which migration command to run', async (origin, command) => {
    const response = await callWith(unmigrated, origin)
    expect(response.status).toBe(503)
    expect(await body(response)).toEqual({
      error: `The database is missing tables this version needs. Run ${command}, then try again.`,
    })
  })

  it('keeps other database failures a plain server error', async () => {
    const locked = {
      prepare: () => ({}),
      batch: () => Promise.reject(new Error('D1_ERROR: database is locked')),
    } as unknown as D1Database
    const response = await callWith(locked)
    expect(response.status).toBe(500)
    expect(await body(response)).toEqual({ error: 'Something went wrong on the server.' })
  })
})
