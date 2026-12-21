import type { Book } from '../shared/books.ts'
import type { LedgerScope } from '../shared/types.ts'
import { z } from 'zod'
import { MAX_IMAGES } from '../shared/agent.ts'
import { BOOKS, isBook } from '../shared/books.ts'
import { isValidDate } from '../shared/dates.ts'
import { cleanName } from '../shared/names.ts'
import { HttpError } from './http.ts'

const id = z.string().regex(/^[\w-]{1,64}$/, 'Invalid id.')
const date = z.string().refine(isValidDate, 'Expected a date as YYYY-MM-DD.').nullable()
// Ten billion in either direction is far beyond any real invoice.
const cents = z.int().min(-1_000_000_000_000).max(1_000_000_000_000)
const shortText = z.string().max(200)
const timestamp = z.int().nonnegative()

export const book = z.enum(BOOKS, 'Expected a book: supplier, customer or government.')
export const accountName = z.string().trim().min(1, 'A name is required.').max(120)

/** A name typed for a new or renamed account, stored with its spacing tidied. */
const newAccountName = accountName.transform(cleanName)

export const accountCreate = z.object({ id, book, name: newAccountName })
export const accountUpdate = z.object({ name: newAccountName })
/** Merges the account in the path into `into`, which takes `name` when given. */
export const accountMerge = z.object({
  into: id,
  name: newAccountName.optional(),
})

const recordFields = {
  invoiceDate: date,
  invoiceNo: shortText,
  invoiceAmount: cents,
  chequeDate: date,
  chequeNo: shortText,
  chequeAmount: cents,
  remark: z.string().max(4000),
}

export const recordCreate = z.object({
  id,
  accountId: id,
  invoiceDate: recordFields.invoiceDate.default(null),
  invoiceNo: recordFields.invoiceNo.default(''),
  invoiceAmount: recordFields.invoiceAmount.default(0),
  chequeDate: recordFields.chequeDate.default(null),
  chequeNo: recordFields.chequeNo.default(''),
  chequeAmount: recordFields.chequeAmount.default(0),
  remark: recordFields.remark.default(''),
})

export const recordPatch = z.object(recordFields).partial().refine(
  patch => Object.keys(patch).length > 0,
  'Nothing to update.',
)

const importedAccount = z.object({
  id,
  book,
  name: accountName,
  createdAt: timestamp,
  updatedAt: timestamp,
})

const importedRecord = z.object({
  id,
  accountId: id,
  ...recordFields,
  createdAt: timestamp,
  updatedAt: timestamp,
})

/** Chunks of an import, numbered from 1 in the order they are sent. */
const seq = z.int().min(1)

/** Which book an import replaces; none for every book. */
export const importStart = z.object({
  book: book.nullable().default(null),
})
export const importAccounts = z.object({
  seq,
  accounts: z.array(importedAccount).min(1).max(5000),
})
export const importRecords = z.object({
  seq,
  records: z.array(importedRecord).min(1).max(5000),
})
export const importCommit = z.object({
  accounts: z.int().nonnegative(),
  records: z.int().nonnegative(),
})

export const pendingAccounts = z.array(id).min(1).max(50)

/** The `?book=` of reads that cover one book. */
export function bookParam(params: URLSearchParams): Book {
  const value = params.get('book')
  if (!isBook(value))
    throw new HttpError(400, 'Expected book to be supplier, customer or government.')
  return value
}

/** The scope of `GET /api/accounts/:id/records`: `?year=YYYY|all`, or `?field=invoice|cheque&from=&to=`. */
export function ledgerScope(params: URLSearchParams): LedgerScope {
  const year = params.get('year')
  const from = params.get('from') || null
  const to = params.get('to') || null
  if (year && year !== 'all') {
    if (!/^\d{4}$/.test(year))
      throw new HttpError(400, 'Expected year as YYYY.')
    return {
      kind: 'year',
      year: Number(year),
    }
  }
  if (!from && !to)
    return { kind: 'all' }
  const field = params.get('field') ?? 'invoice'
  if (field !== 'invoice' && field !== 'cheque')
    throw new HttpError(400, 'Expected field to be invoice or cheque.')
  for (const date of [from, to]) {
    if (date && !isValidDate(date))
      throw new HttpError(400, 'Expected dates as YYYY-MM-DD.')
  }
  return { kind: 'range', field, from, to }
}

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/

export function statsQuery(params: URLSearchParams): { metric: 'invoiced' | 'paid', from: string, to: string } {
  const metric = params.get('metric')
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  if (metric !== 'invoiced' && metric !== 'paid')
    throw new HttpError(400, 'Expected metric to be invoiced or paid.')
  if (!MONTH.test(from) || !MONTH.test(to))
    throw new HttpError(400, 'Expected months as YYYY-MM.')
  return { metric, from, to }
}

/** Parses with a schema, turning failures into a readable 400 message. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data)
  if (result.success)
    return result.data
  const issue = result.error.issues[0]
  const path = issue?.path.length
    ? `${issue.path.join('.')}: `
    : ''
  throw new HttpError(400, `${path}${issue?.message ?? 'Invalid request.'}`)
}

// The assistant

export const turnInput = z.object({
  text: z.string().max(8000).default(''),
  images: z.array(id).max(MAX_IMAGES).default([]),
  choices: z.array(z.string().max(200)).max(10).optional(),
  resume: z.boolean().optional(),
})

/** The changes of a list the user leaves out, and the fields they corrected. */
export const changeApproval = z.object({
  skip: z.array(z.string().max(20)).max(400).default([]),
  edits: z.record(z.string().max(20), z.object(recordFields).partial()).default({}),
})

const noteScope = z.enum(['all', ...BOOKS])
const noteText = z.string().trim().min(1, 'A note needs some text.').max(500)

export const noteCreate = z.object({
  text: noteText,
  scope: noteScope.default('all'),
})
export const noteUpdate = z.object({
  text: noteText.optional(),
  scope: noteScope.optional(),
})
