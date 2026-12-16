// Dates are plain calendar days, `YYYY-MM-DD`, with no time zone attached.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function isValidDate(value: string): boolean {
  const match = DATE_RE.exec(value)
  if (!match)
    return false
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/** The calendar day of `date` in the local time zone of whoever runs this. */
export function localDateString(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function today(): string {
  return localDateString(new Date())
}

export function yearOf(date: string): number {
  return Number(date.slice(0, 4))
}

/** "2026-05-14" -> "2026-05" */
export function monthKey(date: string): string {
  return date.slice(0, 7)
}

/** "2026-05-14" -> "2026-Q2" */
export function quarterKey(date: string): string {
  return `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`
}

function toUtc(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
}

/** Whole days from `from` to `to`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000)
}
