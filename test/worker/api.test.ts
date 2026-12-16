import type { LedgerRecord, Snapshot, Supplier } from '../../shared/types.ts'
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

async function snapshot(): Promise<Snapshot> {
  return (await call('/data')).json()
}

describe('auth', () => {
  it('rejects requests without credentials', async () => {
    const response = await call('/data', { auth: false })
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

    const data = await call('/data', {
      auth: false,
      headers: { cookie: cookie.split(';')[0]! },
    })
    expect(data.status).toBe(200)
  })

  it('rejects a tampered session cookie', async () => {
    const forged = `__Host-sr_session=${Math.floor(Date.now() / 1000) + 3600}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`
    const response = await call('/data', {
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
  it('creates, edits and deletes', async () => {
    const created = await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-1', name: 'Acme Hardware' },
    })
    expect(created.status).toBe(201)

    // A retried create is harmless; a different id with the same name (any case) is a conflict.
    expect((await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-1', name: 'Acme Hardware' },
    })).status).toBe(201)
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
    expect(await record.json()).toMatchObject({
      id: 'rec-1',
      invoiceAmount: 123456,
      chequeDate: null,
      remark: '',
    })

    const patched = await call('/records/rec-1', {
      method: 'PATCH',
      json: { chequeDate: '2026-04-01', chequeNo: 'CHQ-9', chequeAmount: 123456 },
    })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toMatchObject({ invoiceNo: 'INV-001', chequeDate: '2026-04-01', chequeAmount: 123456 })

    const renamed = await call('/suppliers/sup-1', {
      method: 'PATCH',
      json: { name: 'Acme Hardware Sdn Bhd' },
    })
    expect(((await renamed.json()) as Supplier).name).toBe('Acme Hardware Sdn Bhd')

    let data = await snapshot()
    expect(data.suppliers.map(s => s.name)).toEqual(['Acme Hardware Sdn Bhd'])
    expect(data.records).toHaveLength(1)

    expect((await call('/records/rec-1', { method: 'DELETE' })).status).toBe(204)
    expect((await call('/records/rec-1', {
      method: 'PATCH',
      json: { remark: 'x' },
    })).status).toBe(404)

    await call('/records', {
      method: 'POST',
      json: { id: 'rec-2', supplierId: 'sup-1' },
    })
    expect((await call('/suppliers/sup-1', { method: 'DELETE' })).status).toBe(204)
    data = await snapshot()
    expect(data.suppliers).toHaveLength(0)
    expect(data.records).toHaveLength(0)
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

    const empty = await call('/suppliers', {
      method: 'POST',
      json: { id: 'sup-e', name: '   ' },
    })
    expect(empty.status).toBe(400)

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

  it('replaces all data in one go', async () => {
    await call('/suppliers', {
      method: 'POST',
      json: { id: 'old', name: 'Old Supplier' },
    })
    const body: Snapshot = {
      suppliers: [
        supplier('a', 'Alpha'),
        supplier('b', 'Beta'),
      ],
      records: [
        record('r1', 'a'),
        record('r2', 'a', { chequeDate: '2026-01-02', chequeAmount: 1000 }),
        record('r3', 'b'),
      ],
    }
    const response = await call('/import', { method: 'POST', json: body })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ suppliers: 2, records: 3 })

    const data = await snapshot()
    expect(data.suppliers.map(s => s.name)).toEqual(['Alpha', 'Beta'])
    expect(data.records.map(r => r.id).sort()).toEqual(['r1', 'r2', 'r3'])
  })

  it('rejects inconsistent files and keeps existing data', async () => {
    const before = await snapshot()
    const response = await call('/import', {
      method: 'POST',
      json: {
        suppliers: [
          supplier('a', 'Alpha'),
        ],
        records: [
          record('r9', 'nope'),
        ],
      },
    })
    expect(response.status).toBe(400)
    expect(await snapshot()).toEqual(before)
  })
})
