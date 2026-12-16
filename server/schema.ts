import { z } from 'zod'
import { isValidDate } from '../shared/dates.ts'
import { HttpError } from './http.ts'

const id = z.string().regex(/^[\w-]{1,64}$/, 'Invalid id.')
const date = z.string().refine(isValidDate, 'Expected a date as YYYY-MM-DD.').nullable()
// Ten billion in either direction is far beyond any real invoice.
const cents = z.int().min(-1_000_000_000_000).max(1_000_000_000_000)
const shortText = z.string().max(200)
const timestamp = z.int().nonnegative()

export const supplierName = z.string().trim().min(1, 'Supplier name is required.').max(120)

export const supplierCreate = z.object({ id, name: supplierName })
export const supplierUpdate = z.object({ name: supplierName })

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
  supplierId: id,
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

export const importBody = z.object({
  suppliers: z.array(z.object({
    id,
    name: supplierName,
    createdAt: timestamp,
    updatedAt: timestamp,
  })).max(10_000),
  records: z.array(z.object({
    id,
    supplierId: id,
    ...recordFields,
    createdAt: timestamp,
    updatedAt: timestamp,
  })).max(500_000),
})

export type ImportBody = z.infer<typeof importBody>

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
