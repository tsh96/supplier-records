// The app's data and its sync with the server.
//
// Every change is applied to local state first, so the UI never waits on the
// network. Writes then go to the server one at a time, in order, and are
// retried while the network or server is down. Edits to one record are
// batched for a moment so typing does not send a request per keystroke.
// Fresh data is pulled on start and whenever the window regains focus, which
// is how changes made on another device show up.

import type { LedgerRecord, RecordFields, Snapshot, Supplier } from '../../shared/types.ts'
import { computed, reactive } from 'vue'
import { emptyRecordFields, isPending, RECORD_FIELD_KEYS } from '../../shared/types.ts'
import { api, ApiError } from './api.ts'
import { toast } from './toast.ts'

export const session = reactive({
  auth: 'unknown' as 'unknown' | 'signed-in' | 'signed-out',
  /** Data is on screen, from the cache or the server. */
  ready: false,
  /** The last refresh could not reach the server. */
  offline: false,
  /** A server problem that blocks the app, such as a missing secret. */
  error: '',
  lastSyncedAt: 0,
})

export const db = reactive({
  suppliers: [] as Supplier[],
  records: [] as LedgerRecord[],
})

export const sync = reactive({
  /** Changes not yet confirmed by the server. */
  pending: 0,
  state: 'idle' as 'idle' | 'saving' | 'retrying',
  error: '',
})

// Derived views

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export const suppliersByName = computed(() => [...db.suppliers].sort((a, b) => collator.compare(a.name, b.name)))
export const supplierById = computed(() => new Map(db.suppliers.map(s => [s.id, s])))
const recordById = computed(() => new Map(db.records.map(r => [r.id, r])))

export const recordsBySupplier = computed(() => {
  const map = new Map<string, LedgerRecord[]>()
  for (const record of db.records) {
    let list = map.get(record.supplierId)
    if (!list)
      map.set(record.supplierId, list = [])
    list.push(record)
  }
  return map
})

export interface PendingTotals { count: number, amount: number }

export const pendingBySupplier = computed(() => {
  const map = new Map<string, PendingTotals>()
  for (const record of db.records) {
    if (!isPending(record))
      continue
    const totals = map.get(record.supplierId) ?? { count: 0, amount: 0 }
    totals.count++
    totals.amount += record.invoiceAmount
    map.set(record.supplierId, totals)
  }
  return map
})

export const pendingTotals = computed(() => {
  let count = 0
  let amount = 0
  for (const totals of pendingBySupplier.value.values()) {
    count += totals.count
    amount += totals.amount
  }
  return { count, amount }
})

// Write queue

interface Operation { run: () => Promise<unknown> }

const queue: Operation[] = []
const patches = new Map<string, { fields: Partial<RecordFields>, timer: ReturnType<typeof setTimeout> }>()
const PATCH_DELAY = 600
let pumping = false
let refreshAfterPump = false
let wakeRetry: (() => void) | null = null
let idleWaiters: (() => void)[] = []
/** Bumped on every local change, so a refresh can tell it raced with an edit. */
let revision = 0
/** Bumped on sign-out, so requests already on the wire cannot bring the old session back. */
let epoch = 0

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

function enqueue(run: () => Promise<unknown>): void {
  queue.push({ run })
  revision++
  updateCounts()
  void pump()
}

/** Small writes use keepalive so they finish even if the tab is closed. */
function write(method: string, path: string, body?: unknown): Promise<unknown> {
  return api(method, path, body, { keepalive: true })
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
        if (queue[0] === entry)
          queue.shift()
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
        if (queue[0] === entry)
          queue.shift()
        refreshAfterPump = true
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

function flushPatch(id: string): void {
  const entry = patches.get(id)
  if (!entry)
    return
  clearTimeout(entry.timer)
  patches.delete(id)
  const fields = entry.fields
  enqueue(() => write('PATCH', `/records/${id}`, fields))
}

/** Sends batched edits now instead of after the typing pause. */
export function flushPending(): void {
  for (const id of [
    ...patches.keys(),
  ])
    flushPatch(id)
}

// Suppliers

export function findSupplierByName(name: string, exceptId?: string): Supplier | undefined {
  const wanted = name.trim().toLowerCase()
  return db.suppliers.find(s => s.id !== exceptId && s.name.toLowerCase() === wanted)
}

export function createSupplier(name: string): Supplier {
  const now = Date.now()
  const supplier: Supplier = {
    id: crypto.randomUUID(),
    name: name.trim(),
    createdAt: now,
    updatedAt: now,
  }
  db.suppliers.push(supplier)
  enqueue(() => write('POST', '/suppliers', { id: supplier.id, name: supplier.name }))
  return supplier
}

export function renameSupplier(id: string, name: string): void {
  const supplier = supplierById.value.get(id)
  const trimmed = name.trim()
  if (!supplier || supplier.name === trimmed)
    return
  supplier.name = trimmed
  supplier.updatedAt = Date.now()
  enqueue(() => write('PATCH', `/suppliers/${id}`, { name: trimmed }))
}

export function deleteSupplier(id: string): void {
  for (const record of recordsBySupplier.value.get(id) ?? [])
    cancelPatch(record.id)
  db.records = db.records.filter(r => r.supplierId !== id)
  db.suppliers = db.suppliers.filter(s => s.id !== id)
  enqueue(() => write('DELETE', `/suppliers/${id}`))
}

// Records

function recordBody(record: LedgerRecord): Omit<LedgerRecord, 'createdAt' | 'updatedAt'> {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...body } = record
  return { ...body }
}

export function addRecord(supplierId: string, fields: Partial<RecordFields> = {}): LedgerRecord {
  const now = Date.now()
  const record: LedgerRecord = {
    id: crypto.randomUUID(),
    supplierId,
    ...emptyRecordFields(),
    ...fields,
    createdAt: now,
    updatedAt: now,
  }
  db.records.push(record)
  const body = recordBody(record)
  enqueue(() => write('POST', '/records', body))
  return recordById.value.get(record.id) ?? record
}

function setField<K extends keyof RecordFields>(record: RecordFields, key: K, value: RecordFields[K]): void {
  record[key] = value
}

export function updateRecord(id: string, changes: Partial<RecordFields>): void {
  const record = recordById.value.get(id)
  if (!record)
    return
  const changed: Partial<RecordFields> = {}
  for (const key of RECORD_FIELD_KEYS) {
    if (key in changes && changes[key] !== record[key]) {
      setField(changed as RecordFields, key, changes[key]!)
      setField(record, key, changes[key]!)
    }
  }
  if (Object.keys(changed).length === 0)
    return
  record.updatedAt = Date.now()
  revision++
  const entry = patches.get(id)
  if (entry)
    clearTimeout(entry.timer)
  patches.set(id, {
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
  }
}

/** Removes a record and returns a copy, so the deletion can be undone. */
export function deleteRecord(id: string): LedgerRecord | undefined {
  const record = recordById.value.get(id)
  if (!record)
    return undefined
  const copy = { ...record }
  cancelPatch(id)
  db.records = db.records.filter(r => r.id !== id)
  enqueue(() => write('DELETE', `/records/${id}`))
  return copy
}

export function restoreRecord(record: LedgerRecord): void {
  if (recordById.value.has(record.id) || !supplierById.value.has(record.supplierId))
    return
  db.records.push({ ...record })
  const body = recordBody(record)
  enqueue(() => write('POST', '/records', body))
}

// Loading and refreshing

const CACHE_KEY = 'supplier-records:snapshot'

function readCache(): Snapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    return raw
      ? JSON.parse(raw) as Snapshot
      : null
  }
  catch {
    return null
  }
}

function writeCache(snapshot: Snapshot): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot))
  }
  catch {
    // Storage full or disabled: the cache only speeds up the first paint.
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

function applySnapshot(snapshot: Snapshot): void {
  db.suppliers = merge(db.suppliers, snapshot.suppliers)
  db.records = merge(db.records, snapshot.records)
}

let refreshing: Promise<void> | null = null

/** Pulls the server's data, after any local changes have been saved. */
export function refresh(): Promise<void> {
  if (!refreshing) {
    const current: Promise<void> = pull().finally(() => {
      if (refreshing === current)
        refreshing = null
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
      const snapshot = await api<Snapshot>('GET', '/data')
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
      applySnapshot(snapshot)
      writeCache(snapshot)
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
  if (cached) {
    applySnapshot(cached)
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

export async function signOut(): Promise<void> {
  // Forget local state first so the screen changes at once and nothing in flight can restore it.
  epoch++
  refreshing = null
  for (const id of Array.from(patches.keys()))
    cancelPatch(id)
  queue.length = 0
  localStorage.removeItem(CACHE_KEY)
  db.suppliers = []
  db.records = []
  session.auth = 'signed-out'
  session.ready = false
  updateCounts()
  await api('DELETE', '/session').catch(() => {})
}

/** Replaces everything on the server with `snapshot`, then reloads. */
export async function importSnapshot(snapshot: Snapshot): Promise<void> {
  flushPending()
  await whenIdle()
  await api('POST', '/import', snapshot)
  revision++
  await refresh()
}

/** The server's current data, for backups. */
export async function fetchSnapshot(): Promise<Snapshot> {
  flushPending()
  await whenIdle()
  return api<Snapshot>('GET', '/data')
}
