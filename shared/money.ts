// Amounts are stored as integer cents so sums never drift.

const formatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** 123456 -> "1,234.56" */
export function formatCents(cents: number): string {
  return formatter.format(cents / 100)
}

/** 123456 -> "1234.56", the form shown while an amount is being edited. */
export function centsToPlain(cents: number): string {
  return (cents / 100).toFixed(2)
}

const MONEY_RE = /^([+-])?(\d*)(?:\.(\d*))?$/

/**
 * Parses what a person typed into an amount field.
 * Accepts thousands separators, a leading sign and any number of decimals
 * (rounded half away from zero to cents). Returns 0 for an empty string and
 * null when the text is not a number.
 */
export function parseMoney(input: string): number | null {
  const text = input.replace(/[\s,]/g, '')
  if (text === '')
    return 0
  const match = MONEY_RE.exec(text)
  if (!match)
    return null
  const [, sign, whole = '', fraction = ''] = match
  if (whole === '' && fraction === '')
    return null
  const digits = `${fraction}000`
  let cents = Number(whole || '0') * 100 + Number(digits.slice(0, 2))
  if (Number(digits[2]) >= 5)
    cents += 1
  if (!Number.isSafeInteger(cents))
    return null
  return sign === '-' && cents !== 0
    ? -cents
    : cents
}

/** Converts a decimal amount, such as one from the old app, to cents. */
export function toCents(amount: number): number {
  if (!Number.isFinite(amount))
    return 0
  return Math.round(Number.parseFloat((amount * 100).toPrecision(15)))
}
