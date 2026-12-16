import { beforeAll, describe, expect, it } from 'vitest'
import { convertLegacyBackup, isLegacyBackup, parseBackup, summarize } from '../../shared/backup.ts'

// The old app stored local midnight as epoch ms; pin a zone east of UTC so a
// conversion that used UTC would land on the previous day and fail.
beforeAll(() => {
  process.env.TZ = 'Asia/Kuala_Lumpur'
})

const localMidnight = (y: number, m: number, d: number): number => new Date(y, m - 1, d).getTime()

function legacyFile(): unknown[] {
  return [
    {
      supplierName: 'ABC Trading',
      items: [
        {
          id: '7d3e9b1c-1111-4c2a-9f00-000000000001',
          invoiceDate: localMidnight(2024, 3, 5),
          invoiceNo: 'INV-1 ',
          invoiceAmount: 1234.56,
          chequeDate: localMidnight(2024, 4, 1),
          chequeNo: 'CHQ1',
          chequeAmount: 1234.56,
          remark: 'ok',
        },
        // A v1.0.0 row: no id yet, empty values.
        {
          invoiceDate: null,
          invoiceNo: '',
          invoiceAmount: 0,
          chequeDate: null,
          chequeNo: '',
          chequeAmount: 0,
          remark: '',
        },
        {
          id: '7d3e9b1c-1111-4c2a-9f00-000000000001',
          invoiceDate: 0,
          invoiceNo: 'dup-id',
          invoiceAmount: 'oops',
          chequeDate: 'never',
          chequeNo: '',
          chequeAmount: null,
          remark: '',
        },
      ],
    },
    { supplierName: ' abc trading ', items: [] },
    { supplierName: '', items: [] },
  ]
}

describe('legacy backup', () => {
  it('is detected', () => {
    expect(isLegacyBackup(legacyFile())).toBe(true)
    expect(isLegacyBackup([
      { foo: 1 },
    ])).toBe(false)
    expect(parseBackup(legacyFile()).kind).toBe('legacy')
  })

  it('converts dates, amounts, ids and names', () => {
    let n = 0
    const { snapshot, warnings } = convertLegacyBackup(legacyFile(), {
      now: 1_700_000_000_000,
      newId: () => `new-${++n}`,
    })

    expect(snapshot.suppliers.map(s => s.name)).toEqual(['ABC Trading', 'abc trading (2)', 'Unnamed supplier'])
    const [first, blank, broken] = snapshot.records
    expect(first).toMatchObject({
      id: '7d3e9b1c-1111-4c2a-9f00-000000000001',
      invoiceDate: '2024-03-05',
      invoiceNo: 'INV-1',
      invoiceAmount: 123456,
      chequeDate: '2024-04-01',
      chequeAmount: 123456,
      supplierId: snapshot.suppliers[0]!.id,
    })
    expect(blank).toMatchObject({ invoiceDate: null, chequeDate: null, invoiceAmount: 0 })
    expect(blank!.id).toMatch(/^new-/)
    // Duplicate id replaced; bad values become empty with a warning each.
    expect(broken!.id).toMatch(/^new-/)
    expect(broken).toMatchObject({
      invoiceDate: null,
      invoiceAmount: 0,
      chequeDate: null,
      chequeAmount: 0,
    })
    expect(warnings).toHaveLength(3)
    // Row order survives through createdAt.
    expect(snapshot.records.map(r => r.createdAt)).toEqual([1_700_000_000_000, 1_700_000_000_001, 1_700_000_000_002])
  })

  it('summarizes totals for checking against the old app', () => {
    const { snapshot } = convertLegacyBackup(legacyFile())
    expect(summarize(snapshot)).toMatchObject({
      suppliers: 3,
      records: 3,
      invoiced: 123456,
      paid: 123456,
      firstDate: '2024-03-05',
      lastDate: '2024-04-01',
    })
  })
})

describe('v2 backup', () => {
  it('passes through', () => {
    const file = {
      format: 'supplier-records',
      version: 2,
      exportedAt: '2026-12-16T00:00:00.000Z',
      suppliers: [],
      records: [],
    }
    expect(parseBackup(file)).toEqual({
      kind: 'v2',
      snapshot: { suppliers: [], records: [] },
      warnings: [],
    })
  })

  it('rejects other JSON', () => {
    expect(() => parseBackup({ hello: 'world' })).toThrow('not a Supplier Records backup')
  })
})
