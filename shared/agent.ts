// The assistant: what its chats, change lists and memory look like to the app.

import type { Book } from './books.ts'
import type { RecordFields } from './types.ts'

export type RecordFieldKey = keyof RecordFields

/** What each field of a record is called in the assistant's screens. */
export const FIELD_LABELS: Record<RecordFieldKey, string> = {
  invoiceDate: 'Invoice date',
  invoiceNo: 'Invoice no.',
  invoiceAmount: 'Invoice amount',
  chequeDate: 'Cheque date',
  chequeNo: 'Cheque no.',
  chequeAmount: 'Cheque amount',
  remark: 'Remark',
}

/** A value the assistant could not read for sure, with what it is unsure of. */
export interface UnsureField {
  field: RecordFieldKey
  question: string
}

interface Change {
  /** Unique within its list. */
  id: string
}

export interface CreateAccountChange extends Change {
  kind: 'create_account'
  accountId: string
  book: Book
  name: string
  /** Existing accounts of the book with a name like this one. */
  similar: string[]
}

export interface RenameAccountChange extends Change {
  kind: 'rename_account'
  accountId: string
  book: Book
  from: string
  name: string
}

export interface MergeAccountsChange extends Change {
  kind: 'merge_accounts'
  book: Book
  fromId: string
  fromName: string
  fromRecords: number
  intoId: string
  intoName: string
  intoRecords: number
  /** The name the account kept ends up with. */
  name: string
}

interface RecordChange extends Change {
  recordId: string
  accountId: string
  accountName: string
  book: Book
  unsure: UnsureField[]
  /** Where it was read, such as a line of a photo. */
  source: string
  note: string
}

export interface CreateRecordChange extends RecordChange {
  kind: 'create_record'
  fields: RecordFields
}

export interface UpdateRecordChange extends RecordChange {
  kind: 'update_record'
  /** The record as it was when the change was proposed. */
  current: RecordFields
  /** The fields that change, with their new values. */
  set: Partial<RecordFields>
}

export type ChangeItem = CreateAccountChange | RenameAccountChange | MergeAccountsChange | CreateRecordChange | UpdateRecordChange

export type ChangeResult
  = | { status: 'saved' }
  /** Left out by the user. */
    | { status: 'skipped' }
    | { status: 'failed', reason: string }

export type ChangeListStatus = 'pending' | 'applying' | 'applied' | 'cancelled'

export interface ChangeList {
  id: string
  chatId: string
  status: ChangeListStatus
  title: string
  items: ChangeItem[]
  assumptions: string[]
  results: Record<string, ChangeResult>
  createdAt: number
}

/** What the user confirms: the changes to leave out, and new values for some fields. */
export interface ChangeApproval {
  skip: string[]
  edits: Record<string, Partial<RecordFields>>
}

export interface AskOption {
  label: string
  description: string
}

export interface ChatImage {
  id: string
  width: number
  height: number
}

/** One thing shown in a chat. */
export type TranscriptItem
  = | { kind: 'user', id: string, text: string, images: ChatImage[] }
    | { kind: 'assistant', id: string, text: string }
    | { kind: 'ask', id: string, question: string, context: string, options: AskOption[], multiSelect: boolean, answer: string | null }
    | { kind: 'changes', id: string, list: ChangeList }
    | { kind: 'memory', id: string, logId: number, text: string, undone: boolean }

/**
 * `running` while a turn is under way, `waiting` for an answer to a question,
 * `interrupted` when a turn stopped before the assistant replied.
 */
export type ChatStatus = 'idle' | 'running' | 'waiting' | 'interrupted'

export interface ChatView {
  id: string
  status: ChatStatus
  items: TranscriptItem[]
  createdAt: number
}

/** What a turn sends back as it goes, one JSON object per line. */
export type TurnEvent
  = | { type: 'text', delta: string }
  /** What the assistant is doing, such as looking accounts up. */
    | { type: 'status', text: string }
  /** The chat moved on a step: fetch it again to show it. */
    | { type: 'step' }
    | { type: 'error', message: string }
    | { type: 'done' }

/** What a turn takes: the user's words and photos, or an answer to the question asked. */
export interface TurnInput {
  text: string
  images: string[]
  /** The options picked, by label, when answering a question. */
  choices?: string[]
  /** Run the turn again from where it stopped, adding nothing. */
  resume?: boolean
}

export type NoteScope = 'all' | Book

export interface MemoryNote {
  id: string
  text: string
  scope: NoteScope
  basis: string
  status: 'active' | 'retired'
  retiredReason: string
  createdAt: number
  updatedAt: number
  usedAt: number | null
}

export interface MemoryAlias {
  id: string
  accountId: string
  accountName: string
  book: Book
  alias: string
  source: 'assistant' | 'user' | 'rename' | 'merge'
  basis: string
  createdAt: number
}

export interface MemoryLogEntry {
  id: number
  at: number
  actor: 'assistant' | 'user'
  text: string
  undone: boolean
}

export interface MemoryView {
  notes: MemoryNote[]
  aliases: MemoryAlias[]
  log: MemoryLogEntry[]
}

/** The largest photo sent to the assistant, in bytes, and the number in one message. */
export const MAX_IMAGE_BYTES = 4_000_000
export const MAX_IMAGES = 4
export const MAX_PREVIEW_BYTES = 300_000
