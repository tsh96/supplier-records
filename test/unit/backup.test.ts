import { beforeAll, describe, expect, it } from 'vitest'
import { checkSnapshot, convertLegacyBackup, inBook, isLegacyBackup, isLegacyCustomerBackup, parseBackup, summarize } from '../../shared/backup.ts'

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

describe('legacy supplier backup', () => {
  it('is detected', () => {
    expect(isLegacyBackup(legacyFile())).toBe(true)
    expect(isLegacyBackup([
      { foo: 1 },
    ])).toBe(false)
    expect(parseBackup(legacyFile())).toMatchObject({ kind: 'legacy-suppliers', book: 'supplier' })
  })

  it('converts dates, amounts, ids and names', () => {
    let n = 0
    const { snapshot, warnings } = convertLegacyBackup(legacyFile(), 'supplier', {
      now: 1_700_000_000_000,
      newId: () => `new-${++n}`,
    })

    expect(snapshot.accounts.map(a => [a.book, a.name])).toEqual([
      ['supplier', 'ABC Trading'],
      ['supplier', 'abc trading (2)'],
      ['supplier', 'Unnamed supplier'],
    ])
    const [first, blank, broken] = snapshot.records
    expect(first).toMatchObject({
      id: '7d3e9b1c-1111-4c2a-9f00-000000000001',
      invoiceDate: '2024-03-05',
      invoiceNo: 'INV-1',
      invoiceAmount: 123456,
      chequeDate: '2024-04-01',
      chequeAmount: 123456,
      accountId: snapshot.accounts[0]!.id,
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
    const { snapshot } = convertLegacyBackup(legacyFile(), 'supplier')
    expect(summarize(snapshot)).toMatchObject({
      accounts: 3,
      records: 3,
      books: {
        supplier: { accounts: 3, records: 3 },
        customer: { accounts: 0, records: 0 },
        government: { accounts: 0, records: 0 },
      },
      invoiced: 123456,
      paid: 123456,
      firstDate: '2024-03-05',
      lastDate: '2024-04-01',
    })
  })
})

/** What the old customer and government apps save: the same shape for both. */
function customerFile(): unknown {
  return {
    version: '1.0.0',
    customerAccounts: [
      {
        customerName: 'Kedai Runcit Ali',
        items: [
          {
            id: 'c0ffee00-0000-4000-8000-000000000001',
            invoiceDate: localMidnight(2025, 6, 30),
            invoiceNo: 'S-100',
            invoiceAmount: 88.8,
            chequeDate: null,
            chequeNo: '',
            chequeAmount: 0,
            remark: 'net 30',
          },
        ],
      },
      { customerName: 'Kedai Runcit Ali', items: [] },
    ],
    selectedCustomerName: 'Kedai Runcit Ali',
  }
}

describe('legacy customer backup', () => {
  it('is detected and goes into Customers by default', () => {
    expect(isLegacyCustomerBackup(customerFile())).toBe(true)
    expect(isLegacyCustomerBackup({ customerAccounts: 'no' })).toBe(false)
    const parsed = parseBackup(customerFile(), {
      now: 5,
      newId: (() => {
        let n = 0
        return () => `c-${++n}`
      })(),
    })
    expect(parsed.kind).toBe('legacy-customers')
    expect(parsed.book).toBe('customer')
    expect(parsed.snapshot.accounts.map(a => [a.id, a.book, a.name])).toEqual([
      ['c-1', 'customer', 'Kedai Runcit Ali'],
      ['c-2', 'customer', 'Kedai Runcit Ali (2)'],
    ])
    expect(parsed.snapshot.records).toEqual([
      expect.objectContaining({
        id: 'c0ffee00-0000-4000-8000-000000000001',
        accountId: 'c-1',
        invoiceDate: '2025-06-30',
        invoiceAmount: 8880,
        remark: 'net 30',
      }),
    ])
    expect(parsed.warnings).toEqual(['Customer "Kedai Runcit Ali" appears more than once; the copy was renamed "Kedai Runcit Ali (2)".'])
  })

  it('moves into another book, such as Government', () => {
    const { snapshot } = parseBackup(customerFile())
    const moved = inBook(snapshot, 'government')
    expect(new Set(moved.accounts.map(a => a.book))).toEqual(new Set(['government']))
    expect(moved.records).toEqual(snapshot.records)
    expect(checkSnapshot(moved)).toBeNull()
    expect(summarize(moved).books.government).toEqual({ accounts: 2, records: 1 })
  })

  it('names an unnamed customer after its book', () => {
    const { snapshot } = convertLegacyBackup([
      { customerName: '  ', items: [] },
    ], 'government')
    expect(snapshot.accounts[0]).toMatchObject({ book: 'government', name: 'Unnamed customer' })
  })
})

describe('v3 backup', () => {
  const account = (id: string, book: string, name: string): unknown => ({
    id,
    book,
    name,
    createdAt: 1,
    updatedAt: 1,
  })

  it('passes through with every book', () => {
    const file = {
      format: 'account-records',
      version: 3,
      exportedAt: '2026-12-16T00:00:00.000Z',
      accounts: [
        account('s', 'supplier', 'Same'),
        account('c', 'customer', 'Same'),
      ],
      records: [],
    }
    const parsed = parseBackup(file)
    expect(parsed).toMatchObject({ kind: 'v3', book: null, warnings: [] })
    expect(parsed.snapshot.accounts).toHaveLength(2)
    // The same name may appear once per book.
    expect(checkSnapshot(parsed.snapshot)).toBeNull()
  })

  it('finds names used twice in one book, and unknown books', () => {
    expect(checkSnapshot({
      accounts: [
        account('a', 'customer', 'Same'),
        account('b', 'customer', 'SAME'),
      ] as never,
      records: [],
    })).toBe('Two customers are named "SAME".')
    const odd = parseBackup({
      format: 'account-records',
      version: 3,
      exportedAt: '2026-12-16T00:00:00.000Z',
      accounts: [
        account('a', 'vendor', 'X'),
      ],
      records: [],
    })
    expect(checkSnapshot(odd.snapshot)).toBe('Account a is in an unknown book.')
  })
})

describe('v2 backup', () => {
  it('goes into Suppliers', () => {
    const file = {
      format: 'supplier-records',
      version: 2,
      exportedAt: '2026-12-16T00:00:00.000Z',
      suppliers: [
        {
          id: 's1',
          name: 'Acme',
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      records: [
        {
          id: 'r1',
          supplierId: 's1',
          invoiceDate: '2026-01-01',
          invoiceNo: 'A',
          invoiceAmount: 100,
          chequeDate: null,
          chequeNo: '',
          chequeAmount: 0,
          remark: '',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }
    expect(parseBackup(file)).toEqual({
      kind: 'v2',
      book: 'supplier',
      snapshot: {
        accounts: [
          {
            id: 's1',
            book: 'supplier',
            name: 'Acme',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
        records: [
          expect.objectContaining({ id: 'r1', accountId: 's1' }),
        ],
      },
      warnings: [],
    })
    expect(parseBackup(file).snapshot.records[0]).not.toHaveProperty('supplierId')
  })

  it('rejects other JSON', () => {
    expect(() => parseBackup({ hello: 'world' })).toThrow('not a backup of Account Records')
  })
})
