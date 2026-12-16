import { describe, expect, it } from 'vitest'
import { formatDate, formatMonth, shortMonth } from '../../src/lib/format.ts'

describe('formatDate', () => {
  it('uses three-letter months, September included', () => {
    expect(formatDate('2024-09-12')).toBe('12 Sep 2024')
    expect(formatDate('2026-03-05')).toBe('05 Mar 2026')
  })

  it('is blank without a date', () => {
    expect(formatDate(null)).toBe('')
  })
})

describe('month names', () => {
  it('formats a month key and a month index', () => {
    expect(formatMonth('2026-12')).toBe('December 2026')
    expect(shortMonth(8)).toBe('Sep')
  })
})
