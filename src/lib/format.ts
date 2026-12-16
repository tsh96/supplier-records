import { formatCents } from '../../shared/money.ts'

export { formatCents }

/** Blank for zero, so empty cells stay quiet. */
export function money(cents: number): string {
  return cents === 0
    ? ''
    : formatCents(cents)
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]
const LONG_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

// Fixed names rather than Intl: en-GB writes "Sept", which breaks the three-letter column.
function parts(date: string): { year: string, month: number, day: string } {
  return {
    year: date.slice(0, 4),
    month: Number(date.slice(5, 7)) - 1,
    day: date.slice(8, 10),
  }
}

/** "2026-03-05" -> "05 Mar 2026" */
export function formatDate(date: string | null): string {
  if (!date)
    return ''
  const { year, month, day } = parts(date)
  return `${day} ${MONTHS[month]} ${year}`
}

/** "2026-03" -> "March 2026" */
export function formatMonth(month: string): string {
  const { year, month: index } = parts(`${month}-01`)
  return `${LONG_MONTHS[index]} ${year}`
}

export function shortMonth(monthIndex: number): string {
  return MONTHS[monthIndex] ?? ''
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1
    ? one
    : many}`
}
