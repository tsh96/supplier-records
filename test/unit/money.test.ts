import { describe, expect, it } from 'vitest'
import { formatCents, parseMoney, toCents } from '../../shared/money.ts'

describe('parseMoney', () => {
  it.each([
    ['', 0],
    ['0', 0],
    ['12', 1200],
    ['12.3', 1230],
    ['1,234.56', 123456],
    [' 1 234.56 ', 123456],
    ['.5', 50],
    ['12.', 1200],
    ['-45.10', -4510],
    ['1.005', 101],
    ['1.004', 100],
    ['-0.004', 0],
  ])('%j -> %d', (input, cents) => {
    expect(parseMoney(input)).toBe(cents)
  })

  it.each(['abc', '.', '1.2.3', '12a', '--1'])('rejects %j', (input) => {
    expect(parseMoney(input)).toBeNull()
  })
})

describe('formatCents', () => {
  it('formats with separators and two decimals', () => {
    expect(formatCents(123456789)).toBe('1,234,567.89')
    expect(formatCents(5)).toBe('0.05')
    expect(formatCents(-4510)).toBe('-45.10')
  })
})

describe('toCents', () => {
  it('rounds floating point amounts from the old app', () => {
    expect(toCents(1234.56)).toBe(123456)
    expect(toCents(0.1 + 0.2)).toBe(30)
    expect(toCents(1.005)).toBe(101)
    expect(toCents(Number.NaN)).toBe(0)
  })
})
