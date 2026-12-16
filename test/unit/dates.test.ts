import { describe, expect, it } from 'vitest'
import { daysBetween, isValidDate, monthKey, quarterKey } from '../../shared/dates.ts'

describe('dates', () => {
  it('validates real calendar days', () => {
    expect(isValidDate('2024-02-29')).toBe(true)
    expect(isValidDate('2025-02-29')).toBe(false)
    expect(isValidDate('2026-13-01')).toBe(false)
    expect(isValidDate('2026-1-01')).toBe(false)
  })

  it('groups into months and quarters', () => {
    expect(monthKey('2026-05-14')).toBe('2026-05')
    expect(quarterKey('2026-01-01')).toBe('2026-Q1')
    expect(quarterKey('2026-06-30')).toBe('2026-Q2')
    expect(quarterKey('2026-12-31')).toBe('2026-Q4')
  })

  it('counts days across DST-free calendar math', () => {
    expect(daysBetween('2026-01-01', '2026-03-01')).toBe(59)
    expect(daysBetween('2026-03-01', '2026-03-01')).toBe(0)
  })
})
