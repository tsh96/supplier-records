// The assistant's memory: rule notes in plain words, and other names for
// accounts. Every change is logged with the row before and after it, so the
// user can undo any one of them.

import type { MemoryAlias, MemoryLogEntry, MemoryNote, MemoryView, NoteScope } from '../../shared/agent.ts'
import type { Book } from '../../shared/books.ts'
import { BOOK_INFO } from '../../shared/books.ts'
import { cleanName, nameKey } from '../../shared/names.ts'
import { HttpError } from '../http.ts'

/** Who made a change, and in which chat and tool call when it was the assistant. */
export interface Actor {
  actor: 'assistant' | 'user'
  chatId?: string | null
  toolUseId?: string | null
}

const NOTE_COLUMNS = `id, text, scope, basis, status, retired_reason AS retiredReason,
  created_at AS createdAt, updated_at AS updatedAt, used_at AS usedAt`

interface AliasRow {
  id: string
  accountId: string
  alias: string
  aliasKey: string
  source: MemoryAlias['source']
  basis: string
  createdAt: number
}

const ALIAS_COLUMNS = `id, account_id AS accountId, alias, alias_key AS aliasKey, source, basis, created_at AS createdAt`

export const MAX_NOTE_LENGTH = 500

export async function listNotes(db: D1Database, status: 'active' | null = null): Promise<MemoryNote[]> {
  const where = status
    ? 'WHERE status = ?1'
    : ''
  const statement = db.prepare(`SELECT ${NOTE_COLUMNS} FROM agent_notes ${where} ORDER BY created_at`)
  const { results } = await (status
    ? statement.bind(status)
    : statement).all<MemoryNote>()
  return results
}

/** The active notes as the model reads them, one per line with its id. */
export function notesText(notes: MemoryNote[]): string {
  const active = notes.filter(note => note.status === 'active')
  if (active.length === 0)
    return '(No notes yet.)'
  return active.map((note) => {
    const scope = note.scope === 'all'
      ? 'all books'
      : `${note.scope} book`
    return `- [${note.id}] (${scope}) ${note.text}`
  }).join('\n')
}

function logStatement(db: D1Database, actor: Actor, kind: 'note' | 'alias', target: string, before: unknown, after: unknown): D1PreparedStatement {
  return db.prepare(`INSERT INTO agent_memory_log (at, actor, chat_id, tool_use_id, kind, target, before, after)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING id`).bind(
    Date.now(),
    actor.actor,
    actor.chatId ?? null,
    actor.toolUseId ?? null,
    kind,
    target,
    before === null
      ? null
      : JSON.stringify(before),
    after === null
      ? null
      : JSON.stringify(after),
  )
}

function putNote(db: D1Database, note: MemoryNote): D1PreparedStatement {
  return db.prepare(`INSERT INTO agent_notes (id, text, scope, basis, status, retired_reason, created_at, updated_at, used_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT (id) DO UPDATE SET text = excluded.text, scope = excluded.scope, basis = excluded.basis,
      status = excluded.status, retired_reason = excluded.retired_reason, updated_at = excluded.updated_at`)
    .bind(note.id, note.text, note.scope, note.basis, note.status, note.retiredReason, note.createdAt, note.updatedAt, note.usedAt)
}

async function noteById(db: D1Database, id: string): Promise<MemoryNote | null> {
  return db.prepare(`SELECT ${NOTE_COLUMNS} FROM agent_notes WHERE id = ?1`).bind(id).first<MemoryNote>()
}

/** Writes a note and logs it, returning the log entry's id. */
async function saveNote(db: D1Database, actor: Actor, before: MemoryNote | null, after: MemoryNote | null): Promise<number> {
  const id = (after ?? before)!.id
  const write = after
    ? putNote(db, after)
    : db.prepare('DELETE FROM agent_notes WHERE id = ?1').bind(id)
  const [, log] = await db.batch<{ id: number }>([
    write,
    logStatement(db, actor, 'note', id, before, after),
  ])
  return log!.results[0]!.id
}

function noteText(text: string): string {
  const clean = text.trim()
  if (!clean)
    throw new HttpError(400, 'A note needs some text.')
  if (clean.length > MAX_NOTE_LENGTH)
    throw new HttpError(400, `Keep a note under ${MAX_NOTE_LENGTH} characters.`)
  return clean
}

export async function addNote(db: D1Database, actor: Actor, input: { text: string, scope: NoteScope, basis: string }): Promise<{ note: MemoryNote, logId: number }> {
  const now = Date.now()
  const note: MemoryNote = {
    id: `n-${crypto.randomUUID().slice(0, 8)}`,
    text: noteText(input.text),
    scope: input.scope,
    basis: input.basis.trim(),
    status: 'active',
    retiredReason: '',
    createdAt: now,
    updatedAt: now,
    usedAt: null,
  }
  return { note, logId: await saveNote(db, actor, null, note) }
}

export async function editNote(db: D1Database, actor: Actor, id: string, changes: { text?: string, scope?: NoteScope, basis?: string }): Promise<{ note: MemoryNote, logId: number }> {
  const before = await noteById(db, id)
  if (!before)
    throw new HttpError(404, `No note ${id}.`)
  const note: MemoryNote = {
    ...before,
    text: changes.text === undefined
      ? before.text
      : noteText(changes.text),
    scope: changes.scope ?? before.scope,
    basis: changes.basis?.trim() || before.basis,
    status: 'active',
    retiredReason: '',
    updatedAt: Date.now(),
  }
  return { note, logId: await saveNote(db, actor, before, note) }
}

export async function retireNote(db: D1Database, actor: Actor, id: string, reason: string): Promise<{ note: MemoryNote, logId: number }> {
  const before = await noteById(db, id)
  if (!before)
    throw new HttpError(404, `No note ${id}.`)
  if (before.status === 'retired')
    throw new HttpError(409, `Note ${id} is already retired.`)
  const note: MemoryNote = {
    ...before,
    status: 'retired',
    retiredReason: reason.trim(),
    updatedAt: Date.now(),
  }
  return { note, logId: await saveNote(db, actor, before, note) }
}

/** Only the user deletes notes; the assistant retires them. */
export async function deleteNote(db: D1Database, id: string): Promise<number | null> {
  const before = await noteById(db, id)
  if (!before)
    return null
  return saveNote(db, { actor: 'user' }, before, null)
}

export async function markNotesUsed(db: D1Database, ids: string[]): Promise<void> {
  if (ids.length === 0)
    return
  await db.prepare('UPDATE agent_notes SET used_at = ?1 WHERE id IN (SELECT value FROM json_each(?2))')
    .bind(Date.now(), JSON.stringify(ids))
    .run()
}

// Aliases

interface Owner {
  id: string
  book: Book
  name: string
}

async function accountOf(db: D1Database, id: string): Promise<Owner> {
  const account = await db.prepare('SELECT id, book, name FROM accounts WHERE id = ?1').bind(id).first<Owner>()
  if (!account)
    throw new HttpError(404, `No account ${id}.`)
  return account
}

/**
 * Adds another name for an account. It may not be the name of another
 * account of the book, nor another name of one, or a name would find two.
 */
export async function addAlias(db: D1Database, actor: Actor, input: { accountId: string, alias: string, basis: string }): Promise<{ alias: AliasRow, logId: number } | { alias: AliasRow, logId: null }> {
  const account = await accountOf(db, input.accountId)
  const alias = cleanName(input.alias)
  const key = nameKey(alias)
  if (!key || alias.length > 120)
    throw new HttpError(400, 'Give a name of 1 to 120 characters.')
  if (key === nameKey(account.name))
    throw new HttpError(400, `"${alias}" is already this account's own name.`)
  const [names, aliases] = await db.batch<{ id: string, name: string }>([
    db.prepare('SELECT id, name FROM accounts WHERE book = ?1 AND id <> ?2').bind(account.book, account.id),
    db.prepare(`SELECT a.account_id AS id, c.name FROM account_aliases a JOIN accounts c ON c.id = a.account_id
      WHERE a.alias_key = ?1 AND c.book = ?2`).bind(key, account.book),
  ])
  const named = names!.results.find(other => nameKey(other.name) === key)
  if (named)
    throw new HttpError(409, `"${alias}" is the name of another ${BOOK_INFO[account.book].one}, ${named.name} (${named.id}).`)
  const existing = aliases!.results[0]
  if (existing && existing.id === account.id) {
    const row = await db.prepare(`SELECT ${ALIAS_COLUMNS} FROM account_aliases WHERE account_id = ?1 AND alias_key = ?2`).bind(account.id, key).first<AliasRow>()
    return { alias: row!, logId: null }
  }
  if (existing)
    throw new HttpError(409, `"${alias}" already stands for ${existing.name} (${existing.id}). Remove that first if it is wrong.`)
  const row: AliasRow = {
    id: `a-${crypto.randomUUID().slice(0, 8)}`,
    accountId: account.id,
    alias,
    aliasKey: key,
    source: actor.actor,
    basis: input.basis.trim(),
    createdAt: Date.now(),
  }
  const [, log] = await db.batch<{ id: number }>([
    insertAlias(db, row),
    logStatement(db, actor, 'alias', row.id, null, row),
  ])
  return { alias: row, logId: log!.results[0]!.id }
}

function insertAlias(db: D1Database, row: AliasRow): D1PreparedStatement {
  return db.prepare(`INSERT INTO account_aliases (id, account_id, alias, alias_key, source, basis, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`).bind(row.id, row.accountId, row.alias, row.aliasKey, row.source, row.basis, row.createdAt)
}

async function aliasById(db: D1Database, id: string): Promise<AliasRow | null> {
  return db.prepare(`SELECT ${ALIAS_COLUMNS} FROM account_aliases WHERE id = ?1`).bind(id).first<AliasRow>()
}

export async function removeAlias(db: D1Database, actor: Actor, input: { accountId: string, alias: string } | { id: string }): Promise<{ alias: AliasRow, logId: number }> {
  const row = 'id' in input
    ? await aliasById(db, input.id)
    : await db.prepare(`SELECT ${ALIAS_COLUMNS} FROM account_aliases WHERE account_id = ?1 AND alias_key = ?2`)
        .bind(input.accountId, nameKey(input.alias))
        .first<AliasRow>()
  if (!row)
    throw new HttpError(404, 'That account has no such other name.')
  const [, log] = await db.batch<{ id: number }>([
    db.prepare('DELETE FROM account_aliases WHERE id = ?1').bind(row.id),
    logStatement(db, actor, 'alias', row.id, row, null),
  ])
  return { alias: row, logId: log!.results[0]!.id }
}

// The log, and undoing an entry

interface LogRow {
  id: number
  at: number
  actor: 'assistant' | 'user'
  chatId: string | null
  toolUseId: string | null
  kind: 'note' | 'alias'
  target: string
  before: string | null
  after: string | null
  undoneAt: number | null
}

const LOG_COLUMNS = `id, at, actor, chat_id AS chatId, tool_use_id AS toolUseId, kind, target, before, after, undone_at AS undoneAt`

function parseRow<T>(json: string | null): T | null {
  return json === null
    ? null
    : JSON.parse(json) as T
}

/** Undoes one logged change, if what it changed is still as it left it. */
export async function undo(db: D1Database, logId: number): Promise<void> {
  const entry = await db.prepare(`SELECT ${LOG_COLUMNS} FROM agent_memory_log WHERE id = ?1`).bind(logId).first<LogRow>()
  if (!entry)
    throw new HttpError(404, 'Nothing to undo.')
  if (entry.undoneAt !== null)
    return
  const mark = db.prepare('UPDATE agent_memory_log SET undone_at = ?1 WHERE id = ?2').bind(Date.now(), logId)
  if (entry.kind === 'note') {
    const before = parseRow<MemoryNote>(entry.before)
    const after = parseRow<MemoryNote>(entry.after)
    const current = await noteById(db, entry.target)
    const same = current === null
      ? after === null
      : after !== null && current.text === after.text && current.status === after.status && current.scope === after.scope
    if (!same)
      throw new HttpError(409, 'This note was changed again since. Edit it on the memory page instead.')
    await db.batch([
      before
        ? putNote(db, {
            ...before,
            updatedAt: Date.now(),
          })
        : db.prepare('DELETE FROM agent_notes WHERE id = ?1').bind(entry.target),
      mark,
    ])
    return
  }
  const before = parseRow<AliasRow>(entry.before)
  const current = await aliasById(db, entry.target)
  if ((current === null) !== (entry.after === null))
    throw new HttpError(409, 'This name was changed again since.')
  if (before) {
    const account = await db.prepare('SELECT id FROM accounts WHERE id = ?1').bind(before.accountId).first()
    if (!account)
      throw new HttpError(409, 'That account no longer exists.')
    try {
      await db.batch([
        insertAlias(db, before),
        mark,
      ])
    }
    catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE'))
        throw new HttpError(409, 'The account has this name again already.')
      throw error
    }
    return
  }
  await db.batch([
    db.prepare('DELETE FROM account_aliases WHERE id = ?1').bind(entry.target),
    mark,
  ])
}

function describe(entry: LogRow): string {
  if (entry.kind === 'note') {
    const before = parseRow<MemoryNote>(entry.before)
    const after = parseRow<MemoryNote>(entry.after)
    if (!before)
      return `Remembered: ${after!.text}`
    if (!after)
      return `Deleted: ${before.text}`
    if (after.status === 'retired' && before.status === 'active')
      return `Stopped using: ${before.text}`
    return `Changed to: ${after.text}`
  }
  const before = parseRow<AliasRow>(entry.before)
  const after = parseRow<AliasRow>(entry.after)
  return after
    ? `Remembered the name: ${after.alias}`
    : `Deleted the name: ${before!.alias}`
}

/** What a logged change says in the chat or on the memory page. */
export async function logEntries(db: D1Database, where: { chatId?: string, limit?: number }): Promise<(MemoryLogEntry & { toolUseId: string | null })[]> {
  const statement = where.chatId
    ? db.prepare(`SELECT ${LOG_COLUMNS} FROM agent_memory_log WHERE chat_id = ?1 ORDER BY id`).bind(where.chatId)
    : db.prepare(`SELECT ${LOG_COLUMNS} FROM agent_memory_log ORDER BY id DESC LIMIT ?1`).bind(where.limit ?? 50)
  const { results } = await statement.all<LogRow>()
  return results.map(entry => ({
    id: entry.id,
    at: entry.at,
    actor: entry.actor,
    text: describe(entry),
    undone: entry.undoneAt !== null,
    toolUseId: entry.toolUseId,
  }))
}

export async function memoryView(db: D1Database): Promise<MemoryView> {
  const [notes, aliases] = await db.batch<unknown>([
    db.prepare(`SELECT ${NOTE_COLUMNS} FROM agent_notes ORDER BY status, created_at`),
    db.prepare(`SELECT a.id, a.account_id AS accountId, c.name AS accountName, c.book, a.alias, a.source, a.basis, a.created_at AS createdAt
      FROM account_aliases a JOIN accounts c ON c.id = a.account_id ORDER BY a.created_at DESC LIMIT 1000`),
  ])
  const log = await logEntries(db, { limit: 30 })
  return {
    notes: notes!.results as MemoryNote[],
    aliases: aliases!.results as MemoryAlias[],
    log: log.map(({ toolUseId, ...entry }) => entry),
  }
}
