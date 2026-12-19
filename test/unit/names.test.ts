import { describe, expect, it } from 'vitest'
import { cleanName, nameKey, searchNames, similarNames } from '../../shared/names.ts'

function named(...names: string[]): { id: string, name: string }[] {
  return names.map((name, i) => ({
    id: String(i),
    name,
  }))
}

function names(items: { name: string }[]): string[] {
  return items.map(item => item.name)
}

describe('cleanName', () => {
  it('trims and makes each run of spaces one', () => {
    expect(cleanName('  ABC   Trading\tSdn  Bhd ')).toBe('ABC Trading Sdn Bhd')
  })
})

describe('nameKey', () => {
  it('ignores case, spacing and punctuation', () => {
    expect(nameKey('ABC Sdn. Bhd.')).toBe(nameKey('abc  sdn bhd'))
    expect(nameKey('Lim & Sons (M)')).toBe(nameKey('lim sons m'))
  })

  it('folds full-width letters and keeps other scripts', () => {
    expect(nameKey('ＡＢＣ　Trading')).toBe(nameKey('ABC Trading'))
    expect(nameKey('大华贸易')).toBe('大华贸易')
    expect(nameKey('大华贸易')).not.toBe(nameKey('大华五金'))
  })

  it('keeps digits, so numbered branches stay apart', () => {
    expect(nameKey('Kedai 88')).not.toBe(nameKey('Kedai 8'))
  })

  it('falls back to the name for one made only of punctuation', () => {
    expect(nameKey(' - ')).toBe('-')
    expect(nameKey('-')).not.toBe(nameKey('+'))
  })
})

describe('similarNames', () => {
  const among = named(
    'ABC Trading Sdn Bhd',
    'Ah Seng Electrical Enterprise',
    'Ah Seng Hardware',
    'Syarikat Lim Brothers',
    'Tan Brothers',
    'abc trading sdn. bhd.',
  )

  it('finds the same name first, then the same business with other company words', () => {
    expect(names(similarNames('ABC Trading Sdn Bhd', among))).toEqual([
      'ABC Trading Sdn Bhd',
      'abc trading sdn. bhd.',
    ])
    expect(names(similarNames('ABC Trading', among))).toEqual([
      'ABC Trading Sdn Bhd',
      'abc trading sdn. bhd.',
    ])
    expect(names(similarNames('Lim Brothers Sdn Bhd', among))).toEqual(['Syarikat Lim Brothers'])
  })

  it('finds shortenings and typing slips', () => {
    expect(names(similarNames('AS Electrical', among))).toEqual(['Ah Seng Electrical Enterprise'])
    expect(names(similarNames('Ah Seng Electircal', among))).toEqual(['Ah Seng Electrical Enterprise'])
    expect(names(similarNames('Tan Brother', among))).toEqual(['Tan Brothers'])
  })

  it('leaves businesses that only share a word apart', () => {
    expect(similarNames('Ah Seng Motor', among)).toEqual([])
    expect(similarNames('ABC', among)).toEqual([])
    expect(similarNames('Lim Brothers 2', named('Lim Brothers 1'))).toEqual([])
  })
})

describe('searchNames', () => {
  const among = named(
    'Ah Seng Electrical',
    'Hardware Ah Seng',
    'Lim Sdn. Bhd.',
    'Seng Heng',
  )

  it('matches every word anywhere, whatever the case and punctuation', () => {
    expect(names(searchNames('seng ah', among))).toEqual(['Ah Seng Electrical', 'Hardware Ah Seng'])
    expect(names(searchNames('lim sdn bhd', among))).toEqual(['Lim Sdn. Bhd.'])
    expect(names(searchNames('limsdn', among))).toEqual(['Lim Sdn. Bhd.'])
  })

  it('puts names starting with the query first, then names with a word starting with it', () => {
    expect(names(searchNames('seng', among))).toEqual(['Seng Heng', 'Ah Seng Electrical', 'Hardware Ah Seng'])
    expect(names(searchNames('ah', among))).toEqual(['Ah Seng Electrical', 'Hardware Ah Seng'])
  })

  it('finds nothing for an empty query', () => {
    expect(searchNames('  ', among)).toEqual([])
  })
})
