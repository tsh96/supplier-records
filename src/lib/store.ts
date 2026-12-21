// The app's data and its sync with the server.
//
// The browser keeps the list of accounts of every book, with the totals the
// server keeps for each account and month, and loads records only for the
// ledger on screen.
// Every change is applied to local state first, so the UI never waits on the
// network. Writes then go to the server one at a time, in order, and are
// retried while the network or server is down. Edits to one record are
// batched for a moment so typing does not send a request per keystroke.
//
// Each write returns the revision of the database before and after it. While
// those follow on from the revision the browser holds, nothing else changed
// in between and the write's answer is all there is to know. When they do
// not, or when the window regains focus, the account list is fetched again;
// that costs one small request when nothing changed. Ledgers are reloaded
// when their account's revision moves on without them.

import type { Book } from '../../shared/books.ts'
import type { AccountsResponse, AccountSummary, LedgerPage, LedgerRecord, LedgerScope, MonthTotals, RecordFields, WriteResult } from '../../shared/types.ts'
import { computed, reactive } from 'vue'
import { BOOKS } from '../../shared/books.ts'
import { newId } from '../../shared/ids.ts'
import { cleanName, nameKey } from '../../shared/names.ts'
import { emptyRecordFields, RECORD_FIELD_KEYS } from '../../shared/types.ts'
import { api, ApiError } from './api.ts'
import { toast } from './toast.ts'

export const session = reactive({
  auth: 'unknown' as 'unknown' | 'signed-in' | 'signed-out',
  /** Data is on screen, from the cache or the server. */
  ready: false,
  /** The last refresh could not reach the server. */
  offline: false,
  /** A refresh of the account list is on its way. */
  syncing: false,
  /** A server problem that blocks the app, such as a missing secret. */
  error: '',
  lastSyncedAt: 0,
})

export const db = reactive({
  /** Every book's accounts. */
  accounts: [] as AccountSummary[],
  /** Every book's month totals. */
  months: [] as MonthTotals[],
  /** The server revision this reflects; null before the first load. */
  revision: null as number | null,
})

export const sync = reactive({
  /** Changes not yet confirmed by the server. */
  pending: 0,
  state: 'idle' as 'idle' | 'saving' | 'retrying',
  error: '',
})

// Local state

interface Operation {
  run: () => Promise<unknown>
  /** The account whose ledgers this changes. */
  accountId: string | null
}

const queue: Operation[] = []
const patches = new Map<string, { accountId: string, fields: Partial<RecordFields>, timer: ReturnType<typeof setTimeout> }>()
const PATCH_DELAY = 600
let pumping = false
let refreshAfterPump = false
let wakeRetry: (() => void) | null = null
let idleWaiters: (() => void)[] = []
/** Bumped on every local change, so a refresh can tell it raced with an edit. */
let revision = 0
/** Bumped on sign-out, so requests already on the wire cannot bring the old session back. */
let epoch = 0
/** Accounts with writes not yet confirmed. */
const busyAccounts = new Map<string, number>()

const LEDGER_CACHE = 8
const ledgers = new Map<string, Ledger>()
/** Bumped to cancel a ledger's load in flight. */
const loads = new WeakMap<Ledger, number>()

// Derived views

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

function byBook<T>(make: () => T): Record<Book, T> {
  return Object.fromEntries(BOOKS.map(book => [
    book,
    make(),
  ])) as Record<Book, T>
}

/** Each book's accounts, by name. */
export const accountsByName = computed(() => {
  const books = byBook<AccountSummary[]>(() => [])
  for (const account of db.accounts)
    books[account.book].push(account)
  for (const list of Object.values(books))
    list.sort((a, b) => collator.compare(a.name, b.name))
  return books
})

export const accountById = computed(() => new Map(db.accounts.map(a => [a.id, a])))

/** Each book's month totals, by month. */
export const monthsByBook = computed(() => {
  const books = byBook<MonthTotals[]>(() => [])
  for (const month of db.months)
    books[month.book].push(month)
  return books
})

export interface BookTotals {
  accounts: number
  records: number
  pendingCount: number
  pendingAmount: number
  /** Accounts with unpaid invoices. */
  owed: number
  oldestPending: string | null
}

export const totals = computed(() => {
  const books = byBook<BookTotals>(() => ({
    accounts: 0,
    records: 0,
    pendingCount: 0,
    pendingAmount: 0,
    owed: 0,
    oldestPending: null,
  }))
  for (const a of db.accounts) {
    const t = books[a.book]
    t.accounts++
    t.records += a.recordCount
    t.pendingCount += a.pendingCount
    t.pendingAmount += a.pendingAmount
    if (a.pendingCount > 0)
      t.owed++
    if (a.oldestPending && (!t.oldestPending || a.oldestPending < t.oldestPending))
      t.oldestPending = a.oldestPending
  }
  return books
})

// Ledgers: the records of one account in one scope, loaded page by page.
// A few stay cached so switching back and forth is instant.

export interface Ledger {
  key: string
  accountId: string
  scope: LedgerScope
  records: LedgerRecord[]
  /** Invoice years the account has records in, newest first. */
  years: number[]
  /** The account revision the records reflect; null while the first page is out. */
  revision: number | null
  loading: boolean
  /** Every page is in. */
  complete: boolean
  error: string
  /** The account changed elsewhere; a reload is due. */
  stale: boolean
}

export function scopeKey(accountId: string, scope: LedgerScope): string {
  switch (scope.kind) {
    case 'all':
      return `${accountId}|all`
    case 'year':
      return `${accountId}|${scope.year}`
    case 'range':
      return `${accountId}|${scope.field}|${scope.from ?? ''}|${scope.to ?? ''}`
  }
}

function scopeQuery(scope: LedgerScope): string {
  const params = new URLSearchParams()
  if (scope.kind === 'all') {
    params.set('year', 'all')
  }
  else if (scope.kind === 'year') {
    params.set('year', String(scope.year))
  }
  else {
    params.set('field', scope.field)
    if (scope.from)
      params.set('from', scope.from)
    if (scope.to)
      params.set('to', scope.to)
  }
  return params.toString()
}

function ledgersOf(accountId: string): Ledger[] {
  return [
    ...ledgers.values(),
  ].filter(l => l.accountId === accountId)
}

/** The ledger for an account and scope, loading it if it is not cached or out of date. */
export function openLedger(accountId: string, scope: LedgerScope): Ledger {
  const key = scopeKey(accountId, scope)
  let ledger = ledgers.get(key)
  if (ledger) {
    // Most recently used goes last.
    ledgers.delete(key)
    ledgers.set(key, ledger)
    const current = accountById.value.get(accountId)?.revision
    if (ledger.stale || ledger.error || (current !== undefined && ledger.revision !== null && current !== ledger.revision && !ledger.loading))
      void loadLedger(ledger)
    return ledger
  }
  ledger = reactive({
    key,
    accountId,
    scope,
    records: [],
    years: [],
    revision: null,
    loading: false,
    complete: false,
    error: '',
    stale: false,
  }) as Ledger
  ledgers.set(key, ledger)
  while (ledgers.size > LEDGER_CACHE)
    ledgers.delete(ledgers.keys().next().value!)
  void loadLedger(ledger)
  return ledger
}

/** Loads every page of a ledger, keeping local edits that have not reached the server. */
async function loadLedger(ledger: Ledger): Promise<void> {
  const generation = (loads.get(ledger) ?? 0) + 1
  loads.set(ledger, generation)
  const sessionEpoch = epoch
  const cancelled = (): boolean => loads.get(ledger) !== generation || epoch !== sessionEpoch || ledgers.get(ledger.key) !== ledger
  ledger.loading = true
  ledger.error = ''
  ledger.stale = false
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await whenAccountIdle(ledger.accountId)
      if (cancelled())
        return
      const startedAt = revision
      const incoming: LedgerRecord[] = []
      let cursor: string | null = null
      let first: LedgerPage | null = null
      let consistent = true
      let pages = 0
      do {
        const query: string = scopeQuery(ledger.scope) + (cursor
          ? `&cursor=${encodeURIComponent(cursor)}`
          : '')
        const page: LedgerPage = await api<LedgerPage>('GET', `/accounts/${ledger.accountId}/records?${query}`)
        if (cancelled())
          return
        first ??= page
        if (page.revision !== first.revision)
          consistent = false
        incoming.push(...page.records)
        cursor = page.next
        pages++
        // A new ledger shows what has come so far, on pages 1, 2, 4, 8…, unless
        // it was edited meanwhile; a reload swaps in only once complete.
        if (!ledger.complete && (pages & (pages - 1)) === 0 && revision === startedAt && !busyAccounts.has(ledger.accountId))
          ledger.records = merge(ledger.records, incoming)
      } while (cursor)
      if (!consistent || revision !== startedAt || busyAccounts.has(ledger.accountId))
        continue
      ledger.records = merge(ledger.records, incoming)
      ledger.years = first!.years ?? []
      ledger.revision = first!.revision
      ledger.complete = true
      return
    }
    ledger.stale = true
  }
  catch (error) {
    if (cancelled())
      return
    if (error instanceof ApiError && error.status === 401)
      session.auth = 'signed-out'
    if (error instanceof ApiError && error.status === 404) {
      ledgers.delete(ledger.key)
      ledger.error = 'This account no longer exists.'
    }
    else {
      ledger.error = error instanceof Error
        ? error.message
        : String(error)
    }
  }
  finally {
    if (loads.get(ledger) === generation)
      ledger.loading = false
  }
}

/** Reuses existing objects so unchanged rows do not re-render. */
function merge<T extends { id: string }>(current: T[], incoming: T[]): T[] {
  const byId = new Map(current.map(item => [item.id, item]))
  return incoming.map((item) => {
    const existing = byId.get(item.id)
    if (!existing)
      return item
    for (const key of Object.keys(item) as (keyof T)[]) {
      if (existing[key] !== item[key])
        existing[key] = item[key]
    }
    return existing
  })
}

/** Copies of a record in the cached ledgers; edits go to all of them. */
function copiesOf(id: string): LedgerRecord[] {
  const copies: LedgerRecord[] = []
  for (const ledger of ledgers.values()) {
    const record = ledger.records.find(r => r.id === id)
    if (record)
      copies.push(record)
  }
  return copies
}

export function findRecord(id: string): LedgerRecord | undefined {
  return copiesOf(id)[0]
}

// Write queue

function markBusy(accountId: string | null, change: 1 | -1): void {
  if (!accountId)
    return
  const count = (busyAccounts.get(accountId) ?? 0) + change
  if (count > 0)
    busyAccounts.set(accountId, count)
  else
    busyAccounts.delete(accountId)
}

function updateCounts(): void {
  sync.pending = queue.length + patches.size
  if (sync.pending === 0 && !pumping) {
    sync.state = 'idle'
    const waiters = idleWaiters
    idleWaiters = []
    waiters.forEach(resolve => resolve())
  }
  else if (sync.state === 'idle') {
    sync.state = 'saving'
  }
}

function whenIdle(): Promise<void> {
  if (sync.pending === 0 && !pumping)
    return Promise.resolve()
  return new Promise(resolve => idleWaiters.push(resolve))
}

async function whenAccountIdle(accountId: string): Promise<void> {
  while (busyAccounts.has(accountId))
    await whenIdle()
}

function enqueue(accountId: string | null, run: () => Promise<unknown>): void {
  queue.push({ run, accountId })
  markBusy(accountId, 1)
  revision++
  updateCounts()
  void pump()
}

/** Small writes use keepalive so they finish even if the tab is closed. */
async function write(method: string, path: string, body?: unknown): Promise<void> {
  const generation = epoch
  const result = await api<WriteResult>(method, path, body, { keepalive: true })
  if (generation === epoch)
    applyWrite(result)
}

function retryDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    wakeRetry = done
    function done(): void {
      clearTimeout(timer)
      wakeRetry = null
      resolve()
    }
  })
}

async function pump(): Promise<void> {
  if (pumping || session.auth === 'signed-out')
    return
  pumping = true
  let delay = 1000
  try {
    while (queue.length > 0) {
      sync.state = 'saving'
      // Remove only this entry: signing out may have emptied the queue while it was out.
      const entry = queue[0]!
      try {
        await entry.run()
        if (queue[0] === entry) {
          queue.shift()
          markBusy(entry.accountId, -1)
        }
        delay = 1000
        sync.error = ''
      }
      catch (error) {
        const failure = error instanceof ApiError
          ? error
          : new ApiError(0, String(error))
        if (failure.status === 401) {
          // Keep the queue; it resumes after signing in again.
          session.auth = 'signed-out'
          break
        }
        if (failure.isTransient) {
          sync.state = 'retrying'
          sync.error = failure.message
          await retryDelay(delay)
          delay = Math.min(delay * 2, 30_000)
          continue
        }
        // The server refused the change. Drop it and reload what the server has.
        if (queue[0] === entry) {
          queue.shift()
          markBusy(entry.accountId, -1)
        }
        refreshAfterPump = true
        if (entry.accountId) {
          for (const ledger of ledgersOf(entry.accountId))
            ledger.stale = true
        }
        toast(`A change was not saved: ${failure.message}`, { tone: 'error' })
      }
      updateCounts()
    }
  }
  finally {
    pumping = false
    updateCounts()
  }
  if (refreshAfterPump) {
    refreshAfterPump = false
    void refresh()
  }
}

/** Takes in what a write changed on the server. */
function applyWrite(result: WriteResult): void {
  if (db.revision !== null && result.revision.before === db.revision)
    db.revision = result.revision.after
  else
    refreshAfterPump = true

  const account = result.account
  if (account) {
    const index = db.accounts.findIndex(a => a.id === account.id)
    if (index === -1)
      db.accounts.push(account)
    else
      Object.assign(db.accounts[index]!, account)
    for (const ledger of ledgersOf(account.id)) {
      if (ledger.revision !== null && ledger.revision === result.accountRevision)
        ledger.revision = account.revision
      else if (!ledger.loading)
        ledger.stale = true
    }
  }

  const { book, keys, rows } = result.months
  if (book && (keys === null || keys.length)) {
    const key = (m: MonthTotals): string => `${m.book}|${m.month}`
    const byMonth = new Map(db.months.map(m => [
      key(m),
      m,
    ]))
    if (keys === null) {
      for (const [k, m] of byMonth) {
        if (m.book === book)
          byMonth.delete(k)
      }
    }
    else {
      for (const month of keys)
        byMonth.delete(`${book}|${month}`)
    }
    for (const row of rows)
      byMonth.set(key(row), row)
    db.months = [
      ...byMonth.values(),
    ].sort((a, b) => a.book.localeCompare(b.book) || a.month.localeCompare(b.month))
  }
  writeCache()
}

function flushPatch(id: string): void {
  const entry = patches.get(id)
  if (!entry)
    return
  clearTimeout(entry.timer)
  patches.delete(id)
  markBusy(entry.accountId, -1)
  const fields = entry.fields
  enqueue(entry.accountId, () => write('PATCH', `/records/${id}`, fields))
}

/** Sends batched edits now instead of after the typing pause. */
export function flushPending(): void {
  for (const id of Array.from(patches.keys()))
    flushPatch(id)
}

// Accounts

/** Another account of `book` with this name, whatever the case, spacing and punctuation. */
export function findAccountByName(book: Book, name: string, exceptId?: string): AccountSummary | undefined {
  const wanted = nameKey(name)
  return db.accounts.find(a => a.book === book && a.id !== exceptId && nameKey(a.name) === wanted)
}

export function createAccount(book: Book, name: string): AccountSummary {
  const now = Date.now()
  const account: AccountSummary = {
    id: newId(),
    book,
    name: cleanName(name),
    createdAt: now,
    updatedAt: now,
    revision: 0,
    recordCount: 0,
    pendingCount: 0,
    pendingAmount: 0,
    oldestPending: null,
    invoiced: 0,
    invoiceCount: 0,
    paid: 0,
    chequeCount: 0,
  }
  db.accounts.push(account)
  enqueue(account.id, () => write('POST', '/accounts', { id: account.id, book, name: account.name }))
  return account
}

export function renameAccount(id: string, name: string): void {
  const account = accountById.value.get(id)
  const trimmed = cleanName(name)
  if (!account || account.name === trimmed)
    return
  account.name = trimmed
  account.updatedAt = Date.now()
  enqueue(id, () => write('PATCH', `/accounts/${id}`, { name: trimmed }))
}

export function deleteAccount(id: string): void {
  for (const [recordId, patch] of patches) {
    if (patch.accountId === id)
      cancelPatch(recordId)
  }
  for (const ledger of ledgersOf(id))
    ledgers.delete(ledger.key)
  db.accounts = db.accounts.filter(a => a.id !== id)
  enqueue(null, () => write('DELETE', `/accounts/${id}`))
}

/** Of two accounts of a book to merge, the one that stays: the one with more records, which moves fewer. */
export function mergeTarget(firstId: string, secondId: string): AccountSummary | undefined {
  const first = accountById.value.get(firstId)
  const second = accountById.value.get(secondId)
  if (!first || !second || first === second || first.book !== second.book)
    return undefined
  return first.recordCount > second.recordCount
    ? first
    : second
}

/**
 * The third account of the book whose name stops the account left by merging
 * these two from taking `name`, as the server would refuse it. The account that
 * stays may always keep its own name, even one that was shared before.
 */
export function mergeNameTakenBy(firstId: string, secondId: string, name: string): AccountSummary | undefined {
  const into = mergeTarget(firstId, secondId)
  if (!into || cleanName(name) === into.name)
    return undefined
  const wanted = nameKey(name)
  return db.accounts.find(a => a.book === into.book && a.id !== firstId && a.id !== secondId && nameKey(a.name) === wanted)
}

/**
 * Makes two accounts of a book one, named `name`: the records of `fromId` move
 * to `intoId` and `fromId` is deleted. Returns the account that is left.
 */
export function mergeAccounts(fromId: string, intoId: string, name: string): AccountSummary | undefined {
  const from = accountById.value.get(fromId)
  const into = accountById.value.get(intoId)
  if (!from || !into || from === into || from.book !== into.book)
    return undefined
  const newName = cleanName(name)
  const body = newName === into.name
    ? { into: into.id }
    : { into: into.id, name: newName }

  // Edits waiting on either account go first; the queue keeps them in order.
  for (const [recordId, patch] of patches) {
    if (patch.accountId === from.id || patch.accountId === into.id)
      flushPatch(recordId)
  }
  for (const key of [
    'recordCount',
    'pendingCount',
    'pendingAmount',
    'invoiced',
    'invoiceCount',
    'paid',
    'chequeCount',
  ] as const)
    into[key] += from[key]
  if (from.oldestPending && (!into.oldestPending || from.oldestPending < into.oldestPending))
    into.oldestPending = from.oldestPending
  into.name = newName
  into.updatedAt = Date.now()
  db.accounts = db.accounts.filter(a => a.id !== from.id)
  // Both ledgers change whole: they load again once the merge is saved.
  for (const ledger of [
    ...ledgersOf(from.id),
    ...ledgersOf(into.id),
  ])
    ledgers.delete(ledger.key)
  enqueue(into.id, () => write('POST', `/accounts/${from.id}/merge`, body))
  return into
}

// Records

function recordBody(record: LedgerRecord): Omit<LedgerRecord, 'createdAt' | 'updatedAt'> {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...body } = record
  return { ...body }
}

/** Adds a record to every cached ledger of its account; each view filters by its own scope. */
function insertLocally(record: LedgerRecord): void {
  for (const ledger of ledgersOf(record.accountId)) {
    if (!ledger.records.some(r => r.id === record.id))
      ledger.records.push({ ...record })
  }
}

export function addRecord(accountId: string, fields: Partial<RecordFields> = {}): LedgerRecord {
  const now = Date.now()
  const record: LedgerRecord = {
    id: newId(),
    accountId,
    ...emptyRecordFields(),
    ...fields,
    createdAt: now,
    updatedAt: now,
  }
  insertLocally(record)
  const body = recordBody(record)
  enqueue(accountId, () => write('POST', '/records', body))
  return record
}

function setField<K extends keyof RecordFields>(record: RecordFields, key: K, value: RecordFields[K]): void {
  record[key] = value
}

export function updateRecord(id: string, changes: Partial<RecordFields>): void {
  const copies = copiesOf(id)
  const record = copies[0]
  if (!record)
    return
  const changed: Partial<RecordFields> = {}
  for (const key of RECORD_FIELD_KEYS) {
    if (key in changes && changes[key] !== record[key])
      setField(changed as RecordFields, key, changes[key]!)
  }
  if (Object.keys(changed).length === 0)
    return
  const now = Date.now()
  for (const copy of copies) {
    Object.assign(copy, changed)
    copy.updatedAt = now
  }
  revision++
  const entry = patches.get(id)
  if (entry)
    clearTimeout(entry.timer)
  else
    markBusy(record.accountId, 1)
  patches.set(id, {
    accountId: record.accountId,
    fields: {
      ...entry?.fields,
      ...changed,
    },
    timer: setTimeout(flushPatch, PATCH_DELAY, id),
  })
  updateCounts()
}

function cancelPatch(id: string): void {
  const entry = patches.get(id)
  if (entry) {
    clearTimeout(entry.timer)
    patches.delete(id)
    markBusy(entry.accountId, -1)
  }
}

/** Removes a record and returns a copy, so the deletion can be undone. */
export function deleteRecord(id: string): LedgerRecord | undefined {
  const record = findRecord(id)
  if (!record)
    return undefined
  const copy = { ...record }
  cancelPatch(id)
  for (const ledger of ledgersOf(record.accountId))
    ledger.records = ledger.records.filter(r => r.id !== id)
  enqueue(record.accountId, () => write('DELETE', `/records/${id}`))
  return copy
}

export function restoreRecord(record: LedgerRecord): void {
  if (findRecord(record.id) || !accountById.value.has(record.accountId))
    return
  insertLocally(record)
  const body = recordBody(record)
  enqueue(record.accountId, () => write('POST', '/records', body))
}

// Loading and refreshing

const CACHE_KEY = 'account-records:summary'
/** Written by the versions that had only suppliers. */
const OLD_CACHE_KEYS = ['supplier-records:snapshot', 'supplier-records:summary']

interface Cache { revision: number, accounts: AccountSummary[], months: MonthTotals[] }

function readCache(): Cache | null {
  try {
    OLD_CACHE_KEYS.forEach(key => localStorage.removeItem(key))
    const raw = localStorage.getItem(CACHE_KEY)
    return raw
      ? JSON.parse(raw) as Cache
      : null
  }
  catch {
    return null
  }
}

let cacheTimer: ReturnType<typeof setTimeout> | null = null

/** Saves the list a moment later, so a burst of writes saves it once. */
function writeCache(): void {
  if (cacheTimer)
    return
  cacheTimer = setTimeout(() => {
    cacheTimer = null
    if (db.revision === null || session.auth === 'signed-out')
      return
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ revision: db.revision, accounts: db.accounts, months: db.months } satisfies Cache))
    }
    catch {
      // Storage full or disabled: the cache only speeds up the first paint.
    }
  }, 1000)
}

function applyAccounts(response: Extract<AccountsResponse, { accounts: unknown }>): void {
  db.accounts = merge(db.accounts, response.accounts)
  db.months = response.months
  db.revision = response.revision
  const byId = accountById.value
  for (const ledger of [
    ...ledgers.values(),
  ]) {
    const account = byId.get(ledger.accountId)
    if (!account)
      ledgers.delete(ledger.key)
    else if (ledger.revision !== null && ledger.revision !== account.revision && !ledger.loading)
      ledger.stale = true
  }
  writeCache()
}

let refreshing: Promise<void> | null = null

/** Pulls the server's account list, after any local changes have been saved. */
export function refresh(): Promise<void> {
  if (!refreshing) {
    session.syncing = true
    const current: Promise<void> = pull().finally(() => {
      if (refreshing === current) {
        refreshing = null
        session.syncing = false
      }
    })
    refreshing = current
  }
  return refreshing
}

async function pull(): Promise<void> {
  if (session.auth === 'signed-out')
    return
  const generation = epoch
  flushPending()
  await whenIdle()
  for (let attempt = 0; attempt < 3; attempt++) {
    if (generation !== epoch)
      return
    const startedAt = revision
    try {
      const known = db.revision === null
        ? ''
        : `?rev=${db.revision}`
      const response = await api<AccountsResponse>('GET', `/accounts${known}`)
      if (generation !== epoch)
        return
      session.auth = 'signed-in'
      session.offline = false
      session.error = ''
      if (revision !== startedAt || sync.pending > 0) {
        // Edited while the request was out: save those edits, then pull again.
        flushPending()
        await whenIdle()
        continue
      }
      if (!response.unchanged)
        applyAccounts(response)
      session.ready = true
      session.lastSyncedAt = Date.now()
      return
    }
    catch (error) {
      if (!(error instanceof ApiError))
        throw error
      if (generation !== epoch)
        return
      if (error.status === 401)
        session.auth = 'signed-out'
      else if (error.isNetwork)
        session.offline = true
      else if (session.ready)
        toast(error.message, { tone: 'error' })
      else
        session.error = error.message
      return
    }
  }
}

let started = false

export async function start(): Promise<void> {
  if (!started) {
    started = true
    listen()
  }
  const cached = readCache()
  if (cached && db.revision === null && Array.isArray(cached.accounts)) {
    db.accounts = cached.accounts
    db.months = cached.months
    db.revision = cached.revision
    session.ready = true
  }
  await refresh()
}

function listen(): void {
  let lastPull = 0
  const pullIfStale = (): void => {
    if (session.auth !== 'signed-in' || Date.now() - lastPull < 5000)
      return
    lastPull = Date.now()
    void refresh()
  }
  window.addEventListener('focus', pullIfStale)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible')
      pullIfStale()
    else
      flushPending()
  })
  window.addEventListener('pagehide', flushPending)
  window.addEventListener('online', () => {
    wakeRetry?.()
    pullIfStale()
  })
  window.addEventListener('beforeunload', (event) => {
    if (sync.pending > 0) {
      flushPending()
      event.preventDefault()
    }
  })
}

// Session

export async function signIn(token: string): Promise<void> {
  await api('POST', '/session', { token })
  session.auth = 'signed-in'
  session.error = ''
  void pump()
  await refresh()
}

const clearHooks: (() => void)[] = []

/** Registers a cache to empty on sign-out. */
export function onClear(hook: () => void): void {
  clearHooks.push(hook)
}

/** Forgets everything held locally. */
function clearLocal(): void {
  clearHooks.forEach(hook => hook())
  epoch++
  refreshing = null
  session.syncing = false
  for (const id of Array.from(patches.keys()))
    cancelPatch(id)
  queue.length = 0
  busyAccounts.clear()
  ledgers.clear()
  localStorage.removeItem(CACHE_KEY)
  db.accounts = []
  db.months = []
  db.revision = null
}

export async function signOut(): Promise<void> {
  // Forget local state first so the screen changes at once and nothing in flight can restore it.
  clearLocal()
  session.auth = 'signed-out'
  session.ready = false
  updateCounts()
  await api('DELETE', '/session').catch(() => {})
}

/** Waits until every local change has reached the server. */
export async function settle(): Promise<void> {
  flushPending()
  await whenIdle()
}

/** After everything on the server was replaced: drops what is held locally and loads afresh. */
export async function reloadAll(): Promise<void> {
  ledgers.clear()
  db.revision = null
  await refresh()
}
