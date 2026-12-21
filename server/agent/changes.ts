// Change lists: what the assistant proposes, checked against the database,
// and what the user confirms, applied through the same writes as the app's
// own so every rule there holds. Nothing here deletes a record or an account.

import type { ChangeApproval, ChangeItem, ChangeList, ChangeResult, CreateRecordChange, RecordFieldKey, UnsureField } from '../../shared/agent.ts'
import type { Book } from '../../shared/books.ts'
import type { LedgerRecord, RecordFields } from '../../shared/types.ts'
import { z } from 'zod'
import { FIELD_LABELS } from '../../shared/agent.ts'
import { BOOKS } from '../../shared/books.ts'
import { isValidDate } from '../../shared/dates.ts'
import { formatCents, parseMoney, toCents } from '../../shared/money.ts'
import { cleanName, nameKey, similarNames } from '../../shared/names.ts'
import { emptyRecordFields, RECORD_FIELD_KEYS } from '../../shared/types.ts'
import * as ledger from '../db.ts'
import { HttpError } from '../http.ts'

// What the model sends

const amount = z.union([
  z.string(),
  z.number(),
])
  .describe('Ringgit as written, such as "716.00". Leave out for none.')
const date = z.string().nullable().describe('YYYY-MM-DD, or null for none.')

const fieldsShape = {
  invoiceDate: date.optional(),
  invoiceNo: z.string().max(200).optional(),
  invoiceAmount: amount.optional(),
  chequeDate: date.optional().describe('The date it was paid: YYYY-MM-DD, or null while unpaid.'),
  chequeNo: z.string().max(200).optional().describe('Cheque number, or the payment reference the memory says to use.'),
  chequeAmount: amount.optional(),
  remark: z.string().max(4000).optional(),
}

const fieldKey = z.enum(RECORD_FIELD_KEYS)

const recordExtras = {
  unsure: z.array(z.object({
    field: fieldKey,
    question: z.string().max(200).describe('What you are unsure of, for the user, such as "37.30 or 37.80?"'),
  })).optional().describe('Fields you could not read for sure.'),
  source: z.string().max(200).optional().describe('Where it was read, such as "line 12".'),
  note: z.string().max(500).optional().describe('Anything the user should know about this change.'),
}

export const changeInput = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create_account'),
    ref: z.string().min(1).max(40).describe('Your name for the new account, such as "new-1", for create_record to refer to.'),
    book: z.enum(BOOKS),
    name: z.string().min(1).max(120),
  }),
  z.object({
    type: z.literal('rename_account'),
    accountId: z.string(),
    name: z.string().min(1).max(120),
  }),
  z.object({
    type: z.literal('merge_accounts'),
    fromId: z.string().describe('The account that goes away; its records move.'),
    intoId: z.string().describe('The account kept.'),
    name: z.string().min(1).max(120).optional().describe('A new name for the account kept, if it should change.'),
  }),
  z.object({
    type: z.literal('create_record'),
    account: z.string().describe('An existing account id, or the ref of a create_account in this list.'),
    ...fieldsShape,
    ...recordExtras,
  }),
  z.object({
    type: z.literal('update_record'),
    recordId: z.string(),
    set: z.object(fieldsShape).describe('Only the fields that change, with their new values.'),
    ...recordExtras,
  }),
])

export const proposalInput = z.object({
  title: z.string().min(1).max(120).describe('What the list is, for its heading, such as "Photo: a page of the sales book".'),
  changes: z.array(changeInput).min(1).max(300),
  assumptions: z.array(z.string().max(300)).max(20).optional().describe('Rules and guesses you applied, in plain words for the user.'),
  rulesUsed: z.array(z.string()).max(50).optional().describe('Ids of the memory notes you followed.'),
})

export type ProposalInput = z.infer<typeof proposalInput>
type FieldsInput = z.infer<z.ZodObject<typeof fieldsShape>>

/** Thrown with every problem found, for the model to fix and try again. */
export class ProposalError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'))
  }
}

function toAmount(value: string | number, problems: string[], where: string): number {
  const cents = typeof value === 'number'
    ? toCents(value)
    : parseMoney(value)
  if (cents === null) {
    problems.push(`${where}: "${value}" is not an amount.`)
    return 0
  }
  return cents
}

/** The fields given, converted to how records keep them. */
function readFields(input: FieldsInput, problems: string[], where: string): Partial<RecordFields> {
  const fields: Partial<RecordFields> = {}
  for (const key of ['invoiceDate', 'chequeDate'] as const) {
    const value = input[key]
    if (value === undefined)
      continue
    if (value !== null && !isValidDate(value))
      problems.push(`${where}: ${key} "${value}" is not a date as YYYY-MM-DD.`)
    else
      fields[key] = value
  }
  for (const key of ['invoiceAmount', 'chequeAmount'] as const) {
    const value = input[key]
    if (value !== undefined)
      fields[key] = toAmount(value, problems, `${where}: ${key}`)
  }
  for (const key of ['invoiceNo', 'chequeNo', 'remark'] as const) {
    const value = input[key]
    if (value !== undefined)
      fields[key] = value.trim()
  }
  return fields
}

function readUnsure(input: { field: RecordFieldKey, question: string }[] | undefined): UnsureField[] {
  return (input ?? []).map(entry => ({
    field: entry.field,
    question: entry.question.trim(),
  }))
}

interface AccountRow {
  id: string
  book: Book
  name: string
  recordCount: number
}

const RECORD_COLUMNS = `id, account_id AS accountId, invoice_date AS invoiceDate, invoice_no AS invoiceNo,
  invoice_amount AS invoiceAmount, cheque_date AS chequeDate, cheque_no AS chequeNo,
  cheque_amount AS chequeAmount, remark, created_at AS createdAt, updated_at AS updatedAt`

function fieldsOf(record: LedgerRecord): RecordFields {
  return Object.fromEntries(RECORD_FIELD_KEYS.map(key => [key, record[key]])) as unknown as RecordFields
}

/**
 * Checks a proposal against the database and turns it into the change list
 * the user sees. Lines already in the app, names already taken and changes
 * that change nothing are problems for the model to fix, not for the user.
 */
export async function checkProposal(db: D1Database, input: ProposalInput): Promise<ChangeItem[]> {
  const problems: string[] = []
  const accountIds = new Set<string>()
  const recordIds = new Set<string>()
  for (const change of input.changes) {
    if (change.type === 'rename_account')
      accountIds.add(change.accountId)
    if (change.type === 'merge_accounts') {
      accountIds.add(change.fromId)
      accountIds.add(change.intoId)
    }
    if (change.type === 'create_record')
      accountIds.add(change.account)
    if (change.type === 'update_record')
      recordIds.add(change.recordId)
  }
  const [accountRows, recordRows] = await db.batch<unknown>([
    db.prepare(`SELECT id, book, name, record_count AS recordCount FROM accounts WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify([...accountIds])),
    db.prepare(`SELECT ${RECORD_COLUMNS} FROM records WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify([...recordIds])),
  ])
  const accounts = new Map((accountRows!.results as AccountRow[]).map(row => [row.id, row]))
  const records = new Map((recordRows!.results as LedgerRecord[]).map(row => [row.id, row]))
  for (const record of records.values()) {
    if (!accounts.has(record.accountId)) {
      const owner = await db.prepare('SELECT id, book, name, record_count AS recordCount FROM accounts WHERE id = ?1').bind(record.accountId).first<AccountRow>()
      if (owner)
        accounts.set(owner.id, owner)
    }
  }

  const items: ChangeItem[] = []
  const nextId = (): string => `c${items.length + 1}`
  /** New accounts by ref. */
  const created = new Map<string, { accountId: string, book: Book, name: string }>()
  /** Names taken by this list in each book, by name key. */
  const claimed = new Map<string, string>()
  const mergedAway = new Set<string>()
  const renamed = new Set<string>()
  const updated = new Set<string>()
  const newInvoices = new Set<string>()

  const claim = async (book: Book, name: string, except: string[], where: string): Promise<boolean> => {
    const key = `${book}|${nameKey(name)}`
    const taken = claimed.get(key) ?? await ledger.nameInUse(db, book, name, except)
    if (taken) {
      problems.push(`${where}: the ${book} book already has an account named "${taken}". Use that account, or pick another name.`)
      return false
    }
    claimed.set(key, name)
    return true
  }

  for (const [index, change] of input.changes.entries()) {
    const where = `changes[${index}] (${change.type})`
    switch (change.type) {
      case 'create_account': {
        const name = cleanName(change.name)
        if (created.has(change.ref)) {
          problems.push(`${where}: ref "${change.ref}" is used twice.`)
          break
        }
        if (!await claim(change.book, name, [], where))
          break
        const accountId = crypto.randomUUID()
        created.set(change.ref, { accountId, book: change.book, name })
        const { results: same } = await db.prepare('SELECT id, name FROM accounts WHERE book = ?1').bind(change.book).all<{ id: string, name: string }>()
        items.push({
          id: nextId(),
          kind: 'create_account',
          accountId,
          book: change.book,
          name,
          similar: similarNames(name, same, 3).map(account => account.name),
        })
        break
      }
      case 'rename_account': {
        const account = accounts.get(change.accountId)
        const name = cleanName(change.name)
        if (!account) {
          problems.push(`${where}: no account ${change.accountId}.`)
          break
        }
        if (name === account.name) {
          problems.push(`${where}: the account is already called "${name}".`)
          break
        }
        if (renamed.has(account.id)) {
          problems.push(`${where}: this account is renamed twice.`)
          break
        }
        if (!await claim(account.book, name, [account.id], where))
          break
        renamed.add(account.id)
        items.push({
          id: nextId(),
          kind: 'rename_account',
          accountId: account.id,
          book: account.book,
          from: account.name,
          name,
        })
        break
      }
      case 'merge_accounts': {
        const from = accounts.get(change.fromId)
        const into = accounts.get(change.intoId)
        if (!from || !into) {
          problems.push(`${where}: no account ${from
            ? change.intoId
            : change.fromId}.`)
          break
        }
        if (from.id === into.id || from.book !== into.book) {
          problems.push(`${where}: only two different accounts of the same book can be merged.`)
          break
        }
        if (mergedAway.has(into.id) || mergedAway.has(from.id)) {
          problems.push(`${where}: an account merged away in this list cannot take part in another merge.`)
          break
        }
        const name = change.name
          ? cleanName(change.name)
          : into.name
        if (name !== into.name && name !== from.name && !await claim(into.book, name, [from.id, into.id], where))
          break
        mergedAway.add(from.id)
        items.push({
          id: nextId(),
          kind: 'merge_accounts',
          book: into.book,
          fromId: from.id,
          fromName: from.name,
          fromRecords: from.recordCount,
          intoId: into.id,
          intoName: into.name,
          intoRecords: into.recordCount,
          name,
        })
        break
      }
      case 'create_record': {
        const fresh = created.get(change.account)
        const account = fresh
          ? { id: fresh.accountId, book: fresh.book, name: fresh.name }
          : accounts.get(change.account)
        if (!account) {
          problems.push(`${where}: no account ${change.account}; give an account id from find_accounts or the ref of a create_account above it.`)
          break
        }
        const fields: RecordFields = {
          ...emptyRecordFields(),
          ...readFields(change, problems, where),
        }
        if (!fields.invoiceNo && !fields.invoiceAmount && !fields.invoiceDate) {
          problems.push(`${where}: a record needs an invoice number, date or amount.`)
          break
        }
        if (fields.invoiceNo) {
          const key = `${account.id}|${fields.invoiceNo.toLowerCase()}`
          if (newInvoices.has(key)) {
            problems.push(`${where}: invoice ${fields.invoiceNo} is in this list twice for the same account.`)
            break
          }
          newInvoices.add(key)
          if (!fresh) {
            const existing = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records WHERE account_id = ?1 AND invoice_no = ?2 COLLATE NOCASE LIMIT 1`)
              .bind(account.id, fields.invoiceNo)
              .first<LedgerRecord>()
            if (existing) {
              problems.push(`${where}: invoice ${fields.invoiceNo} is already in this account as record ${existing.id}. Leave it out if it is the same, or use update_record with the fields that differ.`)
              break
            }
          }
        }
        if (mergedAway.has(account.id)) {
          problems.push(`${where}: account ${account.id} is merged away in this list; put the record in the account it is merged into.`)
          break
        }
        items.push({
          id: nextId(),
          kind: 'create_record',
          recordId: crypto.randomUUID(),
          accountId: account.id,
          accountName: account.name,
          book: account.book,
          fields,
          unsure: readUnsure(change.unsure).filter(entry => entry.field in fields),
          source: change.source?.trim() ?? '',
          note: change.note?.trim() ?? '',
        })
        break
      }
      case 'update_record': {
        const record = records.get(change.recordId)
        const account = record && accounts.get(record.accountId)
        if (!record || !account) {
          problems.push(`${where}: no record ${change.recordId}.`)
          break
        }
        if (updated.has(record.id)) {
          problems.push(`${where}: record ${record.id} is changed twice; put all its fields in one update_record.`)
          break
        }
        const current = fieldsOf(record)
        const given = readFields(change.set, problems, where)
        const set: Partial<RecordFields> = {}
        for (const key of RECORD_FIELD_KEYS) {
          if (given[key] !== undefined && given[key] !== current[key])
            (set as Record<string, unknown>)[key] = given[key]
        }
        if (Object.keys(set).length === 0) {
          problems.push(`${where}: record ${record.id} already has these values; leave it out.`)
          break
        }
        updated.add(record.id)
        items.push({
          id: nextId(),
          kind: 'update_record',
          recordId: record.id,
          accountId: account.id,
          accountName: account.name,
          book: account.book,
          current,
          set,
          unsure: readUnsure(change.unsure).filter(entry => entry.field in set),
          source: change.source?.trim() ?? '',
          note: change.note?.trim() ?? '',
        })
        break
      }
    }
  }
  if (problems.length)
    throw new ProposalError(problems)
  return items
}

// Storing and reading lists

interface ListRow {
  id: string
  chatId: string
  status: ChangeList['status']
  title: string
  items: string
  assumptions: string
  results: string
  createdAt: number
}

const LIST_COLUMNS = `id, chat_id AS chatId, status, title, items, assumptions, results, created_at AS createdAt`

function fromRow(row: ListRow): ChangeList {
  return {
    ...row,
    items: JSON.parse(row.items) as ChangeItem[],
    assumptions: JSON.parse(row.assumptions) as string[],
    results: JSON.parse(row.results) as Record<string, ChangeResult>,
  }
}

export async function saveList(db: D1Database, chatId: string, toolUseId: string, title: string, items: ChangeItem[], assumptions: string[]): Promise<ChangeList> {
  const now = Date.now()
  const list: ChangeList = {
    id: crypto.randomUUID(),
    chatId,
    status: 'pending',
    title: title.trim(),
    items,
    assumptions,
    results: {},
    createdAt: now,
  }
  await db.prepare(`INSERT INTO agent_change_lists (id, chat_id, tool_use_id, status, title, items, assumptions, results, created_at, updated_at)
    VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, '{}', ?7, ?7)`)
    .bind(list.id, chatId, toolUseId, list.title, JSON.stringify(items), JSON.stringify(assumptions), now)
    .run()
  return list
}

export async function getList(db: D1Database, id: string): Promise<ChangeList> {
  const row = await db.prepare(`SELECT ${LIST_COLUMNS} FROM agent_change_lists WHERE id = ?1`).bind(id).first<ListRow>()
  if (!row)
    throw new HttpError(404, 'Change list not found.')
  return fromRow(row)
}

/** The lists of a chat, by the tool call that proposed each. */
export async function listsOfChat(db: D1Database, chatId: string): Promise<Map<string, ChangeList>> {
  const { results } = await db.prepare(`SELECT ${LIST_COLUMNS}, tool_use_id AS toolUseId FROM agent_change_lists WHERE chat_id = ?1`)
    .bind(chatId)
    .all<ListRow & { toolUseId: string }>()
  return new Map(results.map(({ toolUseId, ...row }) => [
    toolUseId,
    fromRow(row),
  ]))
}

// Applying

function money(cents: number): string {
  return `RM ${formatCents(cents)}`
}

/** A field's value as the user reads it. */
export function shownValue(key: RecordFieldKey, value: unknown): string {
  if (key === 'invoiceAmount' || key === 'chequeAmount')
    return money(value as number)
  if (value === null || value === '')
    return 'blank'
  return String(value)
}

function reason(error: unknown): string {
  if (error instanceof HttpError)
    return error.message
  console.error(error)
  return 'Something went wrong on the server, so it wasn\'t saved.'
}

const order: Record<ChangeItem['kind'], number> = {
  create_account: 0,
  rename_account: 1,
  merge_accounts: 2,
  create_record: 3,
  update_record: 3,
}

async function applyItem(db: D1Database, item: ChangeItem, results: Record<string, ChangeResult>, items: ChangeItem[]): Promise<ChangeResult> {
  switch (item.kind) {
    case 'create_account':
      await ledger.createAccount(db, { id: item.accountId, book: item.book, name: item.name })
      return { status: 'saved' }
    case 'rename_account': {
      const now = await db.prepare('SELECT name FROM accounts WHERE id = ?1').bind(item.accountId).first<{ name: string }>()
      if (!now)
        return { status: 'failed', reason: `${item.from} no longer exists.` }
      if (now.name === item.name)
        return { status: 'saved' }
      if (now.name !== item.from)
        return { status: 'failed', reason: `The account was just renamed to ${now.name} elsewhere, so it was left as it is.` }
      await ledger.renameAccount(db, item.accountId, item.name)
      return { status: 'saved' }
    }
    case 'merge_accounts': {
      const from = await db.prepare('SELECT id FROM accounts WHERE id = ?1').bind(item.fromId).first()
      if (!from)
        return { status: 'failed', reason: `${item.fromName} no longer exists, so nothing was merged.` }
      await ledger.mergeAccounts(db, item.fromId, item.intoId, item.name)
      return { status: 'saved' }
    }
    case 'create_record': {
      const parent = items.find(other => other.kind === 'create_account' && other.accountId === item.accountId)
      if (parent && results[parent.id]?.status !== 'saved')
        return { status: 'failed', reason: `The account ${item.accountName} wasn\'t created, so this wasn\'t saved either.` }
      if (item.fields.invoiceNo) {
        const existing = await db.prepare('SELECT id FROM records WHERE account_id = ?1 AND invoice_no = ?2 COLLATE NOCASE AND id <> ?3 LIMIT 1')
          .bind(item.accountId, item.fields.invoiceNo, item.recordId)
          .first()
        if (existing)
          return { status: 'failed', reason: `Invoice ${item.fields.invoiceNo} is already in this account, so it wasn\'t saved twice.` }
      }
      await ledger.createRecord(db, { id: item.recordId, accountId: item.accountId, ...item.fields })
      return { status: 'saved' }
    }
    case 'update_record': {
      const record = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM records WHERE id = ?1`).bind(item.recordId).first<LedgerRecord>()
      if (!record)
        return { status: 'failed', reason: 'This record no longer exists.' }
      const keys = Object.keys(item.set) as RecordFieldKey[]
      const patch: Partial<RecordFields> = {}
      const moved: string[] = []
      for (const key of keys) {
        if (record[key] === item.set[key])
          continue
        if (record[key] !== item.current[key])
          moved.push(`${FIELD_LABELS[key].toLowerCase()} is now ${shownValue(key, record[key])}`)
        else
          (patch as Record<string, unknown>)[key] = item.set[key]
      }
      if (moved.length) {
        const what = record.invoiceNo
          ? `Invoice ${record.invoiceNo}`
          : 'This record'
        return { status: 'failed', reason: `${what} was just changed elsewhere (${moved.join(', ')}), so it wasn\'t overwritten.` }
      }
      if (Object.keys(patch).length)
        await ledger.updateRecord(db, item.recordId, patch)
      return { status: 'saved' }
    }
  }
}

/** Puts the user's edits into the changes, before any is applied. */
function withEdits(items: ChangeItem[], edits: ChangeApproval['edits']): ChangeItem[] {
  return items.map((item) => {
    const edit = edits[item.id]
    if (!edit)
      return item
    if (item.kind === 'create_record') {
      return {
        ...item,
        fields: {
          ...item.fields,
          ...edit,
        },
      } satisfies CreateRecordChange
    }
    if (item.kind === 'update_record') {
      const set = {
        ...item.set,
        ...edit,
      }
      return { ...item, set }
    }
    return item
  })
}

/**
 * Applies the changes of a confirmed list that the user kept, accounts first,
 * one at a time. Each result is kept as soon as it is known, so a retry
 * carries on where the last try stopped rather than writing anything twice.
 */
export async function applyList(db: D1Database, id: string, approval: ChangeApproval): Promise<{ list: ChangeList, notice: string }> {
  const claimed = await db.prepare(`UPDATE agent_change_lists SET status = 'applying', updated_at = ?2
    WHERE id = ?1 AND status IN ('pending', 'applying') RETURNING id`).bind(id, Date.now()).first()
  const list = await getList(db, id)
  if (!claimed) {
    if (list.status === 'cancelled')
      throw new HttpError(409, 'This change list was cancelled.')
    return { list, notice: '' }
  }
  const items = withEdits(list.items, approval.edits)
  const results: Record<string, ChangeResult> = { ...list.results }
  const sorted = [...items].sort((a, b) => order[a.kind] - order[b.kind])
  for (const item of sorted) {
    if (results[item.id])
      continue
    if (approval.skip.includes(item.id)) {
      results[item.id] = { status: 'skipped' }
      continue
    }
    try {
      results[item.id] = await applyItem(db, item, results, items)
    }
    catch (error) {
      results[item.id] = {
        status: 'failed',
        reason: reason(error),
      }
    }
    await db.prepare('UPDATE agent_change_lists SET results = ?2, updated_at = ?3 WHERE id = ?1')
      .bind(id, JSON.stringify(results), Date.now())
      .run()
  }
  await db.prepare(`UPDATE agent_change_lists SET status = 'applied', items = ?2, results = ?3, updated_at = ?4 WHERE id = ?1`)
    .bind(id, JSON.stringify(items), JSON.stringify(results), Date.now())
    .run()
  const applied: ChangeList = {
    ...list,
    status: 'applied',
    items,
    results,
  }
  return {
    list: applied,
    notice: appliedNotice(applied, approval),
  }
}

function describeItem(item: ChangeItem): string {
  switch (item.kind) {
    case 'create_account':
      return `new ${item.book} account "${item.name}" (${item.accountId})`
    case 'rename_account':
      return `rename "${item.from}" to "${item.name}"`
    case 'merge_accounts':
      return `merge "${item.fromName}" into "${item.intoName}"`
    case 'create_record':
      return `new record ${item.fields.invoiceNo || item.fields.invoiceDate || ''} in ${item.accountName} (${item.recordId})`
    case 'update_record':
      return `change record ${item.current.invoiceNo || item.recordId} in ${item.accountName}`
  }
}

/** What the model is told at its next turn about a confirmed list. */
function appliedNotice(list: ChangeList, approval: ChangeApproval): string {
  const counts = { saved: 0, skipped: 0, failed: 0 }
  const lines: string[] = []
  for (const item of list.items) {
    const result = list.results[item.id]
    if (!result)
      continue
    counts[result.status]++
    if (result.status === 'failed')
      lines.push(`- Not saved: ${describeItem(item)}: ${result.reason}`)
    if (result.status === 'skipped')
      lines.push(`- Left out by the user: ${describeItem(item)}`)
  }
  for (const [itemId, edit] of Object.entries(approval.edits)) {
    const item = list.items.find(other => other.id === itemId)
    if (item && !approval.skip.includes(itemId)) {
      const changes = Object.entries(edit).map(([key, value]) => `${key} = ${shownValue(key as RecordFieldKey, value)}`)
      lines.push(`- The user corrected ${describeItem(item)} before saving: ${changes.join(', ')}`)
    }
  }
  return [
    `The user confirmed change list "${list.title}": ${counts.saved} saved, ${counts.skipped} left out, ${counts.failed} not saved.`,
    ...lines,
  ].join('\n')
}

export async function cancelList(db: D1Database, id: string): Promise<{ list: ChangeList, notice: string }> {
  const changed = await db.prepare(`UPDATE agent_change_lists SET status = 'cancelled', updated_at = ?2 WHERE id = ?1 AND status = 'pending' RETURNING id`)
    .bind(id, Date.now())
    .first()
  const list = await getList(db, id)
  if (!changed && list.status !== 'cancelled')
    throw new HttpError(409, 'This change list is already being saved.')
  return {
    list,
    notice: changed
      ? `The user cancelled change list "${list.title}"; nothing in it was saved.`
      : '',
  }
}
