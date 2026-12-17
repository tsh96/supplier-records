// Fills the local dev server with generated data in all three books, through
// the app's own import, so every summary is built the way the app builds it.
// It replaces all local data, so it only talks to a server on this machine.
//   node scripts/seed-local.mjs [records] [base url]
// The default is 1,000,000 records at http://localhost:5173 (`pnpm dev`).
// The access token is read from .dev.vars.
import { readFileSync } from 'node:fs'
import process from 'node:process'

const [recordsArg = '1000000', base = 'http://localhost:5173'] = process.argv.slice(2)
const RECORDS = Number(recordsArg)
if (!Number.isInteger(RECORDS) || RECORDS < 0) {
  console.error(`Not a number of records: ${recordsArg}`)
  process.exit(1)
}
const { hostname } = new URL(base)
if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname) && !hostname.endsWith('.localhost')) {
  console.error(`${base} is not on this machine; the seed replaces all data, so it only runs against a local dev server.`)
  process.exit(1)
}
const vars = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
const token = /^AUTH_TOKEN\s*=\s*"?([^"\n]+)"?/m.exec(vars)?.[1]?.trim()
if (!token) {
  console.error('AUTH_TOKEN not found in .dev.vars')
  process.exit(1)
}
const headers = { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' }

async function call(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${base}/api${path}`, {
      method,
      headers,
      body: body === undefined
        ? undefined
        : JSON.stringify(body),
    })
    if (response.ok) {
      return response.status === 204
        ? null
        : response.json()
    }
    const text = await response.text()
    if (response.status < 500 || attempt >= 3)
      throw new Error(`${method} ${path}: ${response.status} ${text}`)
  }
}

// A fixed seed, so two runs make the same data.
let seed = 20261216
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
const pick = items => items[Math.floor(rand() * items.length)]

const BOOKS = [
  {
    book: 'supplier',
    prefix: 's',
    accounts: 3000,
    share: 0.6,
    name: i => `${pick(['Syarikat', 'Kedai', 'Perniagaan', ''])} ${pick([
      'Ah Seng',
      'Maju',
      'Jaya',
      'Sentosa',
      'Bersatu',
      'Lim',
      'Tan',
      'Wong',
      'Mega',
      'Prima',
    ])} ${pick([
      'Hardware',
      'Trading',
      'Supplies',
      'Enterprise',
      'Steel',
      'Electrical',
      'Timber',
    ])} ${pick(['Sdn Bhd', 'Enterprise', '& Co', ''])} ${String(i).padStart(4, '0')}`,
    remarks: ['Delivered in two parts', 'Price adjusted', 'Short delivery, credit note to follow'],
  },
  {
    book: 'customer',
    prefix: 'c',
    accounts: 1500,
    share: 0.3,
    name: i => `${pick([
      'Restoran',
      'Kedai Runcit',
      'Bengkel',
      'Kontraktor',
      'Pusat',
      'Klinik',
      '',
    ])} ${pick([
      'Ali',
      'Siti',
      'Kumar',
      'Chong',
      'Harmoni',
      'Cahaya',
      'Bintang',
      'Damai',
      'Mutiara',
      'Seri',
    ])} ${pick(['Sdn Bhd', 'Enterprise', 'Trading', ''])} ${String(i).padStart(4, '0')}`,
    remarks: ['Paid by bank transfer', 'Follow up next week', 'Disputed amount'],
  },
  {
    book: 'government',
    prefix: 'g',
    accounts: 300,
    share: 0.1,
    name: i => `${pick([
      'Jabatan Kerja Raya',
      'Majlis Perbandaran',
      'Hospital',
      'Sekolah Kebangsaan',
      'Pejabat Daerah',
      'Jabatan Pendidikan',
      'Balai Polis',
    ])} ${pick([
      'Kuching',
      'Miri',
      'Sibu',
      'Bintulu',
      'Samarahan',
      'Sri Aman',
      'Kapit',
      'Limbang',
    ])} ${String(i).padStart(3, '0')}`,
    remarks: ['Awaiting LO', 'Submitted to finance', 'Resubmit with stamped DO'],
  },
]

const now = Date.now()
const accounts = []
for (const config of BOOKS) {
  config.ids = []
  for (let i = 0; i < config.accounts; i++) {
    const id = `${config.prefix}${String(i).padStart(5, '0')}`
    config.ids.push(id)
    accounts.push({
      id,
      book: config.book,
      name: config.name(i + 1).replace(/\s+/g, ' ').trim(),
      createdAt: now,
      updatedAt: now,
    })
  }
  // Skewed: one large account takes 5% of the book, the rest by a power law.
  const weights = config.ids.map((_, i) => 1 / (i + 20) ** 0.7)
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  config.cumulative = weights.map(w => (acc += w / total))
}

function accountFor(config) {
  if (rand() < 0.05)
    return config.ids[0]
  const r = rand()
  let lo = 0
  let hi = config.cumulative.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (config.cumulative[mid] < r)
      lo = mid + 1
    else hi = mid
  }
  return config.ids[lo]
}

const DAY = 86_400_000
const START = Date.UTC(2015, 0, 1)
const END = Date.UTC(2026, 11, 15)
const iso = t => new Date(t).toISOString().slice(0, 10)

function record(i, config) {
  const t = START + Math.floor(rand() * ((END - START) / DAY)) * DAY
  // Old invoices are nearly all paid; the last few months still have many open.
  // Every record is dated: an undated one shows in every year of its ledger,
  // as a row just added does, so the busiest accounts would fill with blanks.
  const age = (END - t) / DAY
  const paid = rand() < (age > 120
    ? 0.995
    : 0.55)
  const amount = Math.round(1000 + rand() * 5_000_000)
  const cheque = paid
    ? Math.min(t + Math.floor(rand() * 60) * DAY, END)
    : null
  return {
    id: `r${String(i).padStart(7, '0')}`,
    accountId: accountFor(config),
    invoiceDate: iso(t),
    invoiceNo: `${config.prefix.toUpperCase()}-${100000 + i}`,
    invoiceAmount: amount,
    chequeDate: paid
      ? iso(cheque)
      : null,
    chequeNo: paid
      ? String(300000 + i)
      : '',
    chequeAmount: paid
      ? amount
      : 0,
    remark: rand() < 0.03
      ? pick(config.remarks)
      : '',
    createdAt: t + (i % 1000),
    updatedAt: t + (i % 1000),
  }
}

// Each book's share of the records, in one sequence of ids.
const plan = []
let assigned = 0
for (const [index, config] of BOOKS.entries()) {
  const count = index === BOOKS.length - 1
    ? RECORDS - assigned
    : Math.round(RECORDS * config.share)
  plan.push([config, count])
  assigned += count
}

const began = performance.now()
const elapsed = () => `${((performance.now() - began) / 1000).toFixed(1)} s`
const { id } = await call('POST', '/import', { book: null })
let seq = 0
const CHUNK = 2000
try {
  for (let i = 0; i < accounts.length; i += CHUNK) {
    await call('POST', `/import/${id}/accounts`, {
      seq: ++seq,
      accounts: accounts.slice(i, i + CHUNK),
    })
  }
  let next = 0
  for (const [config, count] of plan) {
    for (let done = 0; done < count; done += CHUNK) {
      const chunk = []
      for (let j = done; j < Math.min(done + CHUNK, count); j++)
        chunk.push(record(next++, config))
      await call('POST', `/import/${id}/records`, { seq: ++seq, records: chunk })
      if ((next / CHUNK) % 50 === 0 || done + CHUNK >= count)
        console.log(`${next.toLocaleString('en-US')} of ${RECORDS.toLocaleString('en-US')} records sent, ${elapsed()}`)
    }
  }
  await call('POST', `/import/${id}/commit`, { accounts: accounts.length, records: RECORDS })
}
catch (error) {
  await call('DELETE', `/import/${id}`).catch(() => {})
  throw error
}
for (const [config, count] of plan)
  console.log(`${config.book}: ${config.accounts.toLocaleString('en-US')} accounts, ${count.toLocaleString('en-US')} records`)
console.log(`Done in ${elapsed()}. Reload the app to see the data.`)
