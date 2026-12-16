/** A supplier account. Names are unique, ignoring case. */
export interface Supplier {
  id: string
  name: string
  createdAt: number
  updatedAt: number
}

/** The editable part of a ledger record: one invoice and the cheque that pays it. */
export interface RecordFields {
  /** Calendar date, `YYYY-MM-DD`, or null when not entered yet. */
  invoiceDate: string | null
  invoiceNo: string
  /** Integer cents. */
  invoiceAmount: number
  chequeDate: string | null
  chequeNo: string
  /** Integer cents. */
  chequeAmount: number
  remark: string
}

export interface LedgerRecord extends RecordFields {
  id: string
  supplierId: string
  createdAt: number
  updatedAt: number
}

export interface Snapshot {
  suppliers: Supplier[]
  records: LedgerRecord[]
}

/** The JSON file written by "Download backup" and accepted by import. */
export interface BackupFile extends Snapshot {
  format: 'supplier-records'
  version: 2
  exportedAt: string
}

export const RECORD_FIELD_KEYS = [
  'invoiceDate',
  'invoiceNo',
  'invoiceAmount',
  'chequeDate',
  'chequeNo',
  'chequeAmount',
  'remark',
] as const satisfies readonly (keyof RecordFields)[]

export function emptyRecordFields(): RecordFields {
  return {
    invoiceDate: null,
    invoiceNo: '',
    invoiceAmount: 0,
    chequeDate: null,
    chequeNo: '',
    chequeAmount: 0,
    remark: '',
  }
}

/** A record counts as paid once its cheque date is entered. */
export function isPaid(record: RecordFields): boolean {
  return record.chequeDate !== null
}

/** Unpaid and not an empty placeholder row. */
export function isPending(record: RecordFields): boolean {
  return !isPaid(record) && (record.invoiceAmount !== 0 || record.invoiceNo.trim() !== '')
}
