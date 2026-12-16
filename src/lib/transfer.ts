// Backups and imports move data in chunks, so neither the browser nor the
// Worker ever holds one huge request.

import type { Book } from '../../shared/books.ts'
import type { ExportPage, Snapshot } from '../../shared/types.ts'
import { BOOKS } from '../../shared/books.ts'
import { api, ApiError } from './api.ts'
import { reloadAll, settle, totals } from './store.ts'

export interface Progress { done: number, total: number }

/** Retries a request while the network or server is down. */
async function retrying<T>(run: () => Promise<T>, attempts = 6): Promise<T> {
  let delay = 1000
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    }
    catch (error) {
      if (!(error instanceof ApiError) || !error.isTransient || attempt >= attempts)
        throw error
      await new Promise(resolve => setTimeout(resolve, delay))
      delay *= 2
    }
  }
}

/**
 * The server's data, every book, as a backup file, one account or record per line. Starts
 * over if something changes on the server while the pages come in.
 */
export async function downloadBackup(onProgress: (progress: Progress) => void): Promise<Blob> {
  await settle()
  for (let attempt = 0; attempt < 3; attempt++) {
    const blob = await readBackup(onProgress)
    if (blob)
      return blob
  }
  throw new Error('The data kept changing during the download. Try again.')
}

async function readBackup(onProgress: (progress: Progress) => void): Promise<Blob | null> {
  const exportedAt = new Date().toISOString()
  let parts: BlobPart[] = []
  let revision: number | null = null
  let after = 0
  let done = 0
  let total = 0
  for (;;) {
    const page = await retrying(() => api<ExportPage>('GET', `/export?after=${after}`))
    if (revision === null) {
      revision = page.revision
      total = page.total ?? 0
      const accounts = (page.accounts ?? []).map(a => JSON.stringify(a)).join(',\n')
      parts.push(`{"format":"account-records","version":3,"exportedAt":${JSON.stringify(exportedAt)},\n"accounts":[\n${accounts}\n],\n"records":[\n`)
    }
    else if (page.revision !== revision) {
      return null
    }
    if (page.records.length)
      parts.push(`${done ? ',\n' : ''}${page.records.map(r => JSON.stringify(r)).join(',\n')}`)
    done += page.records.length
    onProgress({ done, total })
    // Folding the parts into a Blob lets the browser keep them out of the JS heap.
    if (parts.length >= 20) {
      parts = [
        new Blob(parts),
      ]
    }
    if (page.next === null)
      break
    after = page.next
  }
  parts.push('\n]}\n')
  return new Blob(parts, { type: 'application/json' })
}

// About 5 ms of Worker CPU to check a chunk this size, half the Free plan's 10 ms.
const CHUNK = 1000

/**
 * Replaces one book on the server with `snapshot`, whose accounts are all in
 * that book, or every book when `book` is null. The server stages the chunks
 * and puts them in at the end, so a failure part way changes nothing.
 */
export async function importBackup(snapshot: Snapshot, book: Book | null, onProgress: (progress: Progress) => void): Promise<void> {
  await settle()
  const { id } = await api<{ id: string }>('POST', '/import', { book })
  const total = snapshot.accounts.length + snapshot.records.length
  const expected = { accounts: snapshot.accounts.length, records: snapshot.records.length }
  let done = 0
  let seq = 0
  onProgress({ done, total })
  try {
    const parts = [
      ['accounts', snapshot.accounts],
      ['records', snapshot.records],
    ] as const
    for (const [kind, items] of parts) {
      for (let i = 0; i < items.length; i += CHUNK) {
        const chunk = items.slice(i, i + CHUNK)
        const number = ++seq
        await retrying(() => api('POST', `/import/${id}/${kind}`, { seq: number, [kind]: chunk }))
        done += chunk.length
        onProgress({ done, total })
      }
    }
    await commit(id, book, expected)
  }
  catch (error) {
    void api('DELETE', `/import/${id}`).catch(() => {})
    throw error
  }
  await reloadAll()
}

async function commit(id: string, book: Book | null, expected: { accounts: number, records: number }): Promise<void> {
  let attempts = 0
  try {
    await retrying(async () => {
      attempts++
      await api('POST', `/import/${id}/commit`, expected)
    })
  }
  catch (error) {
    // A commit that went through but whose answer was lost looks like this on retry.
    if (!(attempts > 1 && error instanceof ApiError && error.status === 409))
      throw error
    await reloadAll()
    let accounts = 0
    let records = 0
    for (const b of book
      ? [book]
      : BOOKS) {
      accounts += totals.value[b].accounts
      records += totals.value[b].records
    }
    if (accounts !== expected.accounts || records !== expected.records)
      throw error
  }
}
