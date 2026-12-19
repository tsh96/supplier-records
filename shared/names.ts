// Account names: how they are stored, when two are the same, and when two
// look alike enough to be one business entered twice.

export interface Named {
  id: string
  name: string
}

/** A name as stored: trimmed, with each run of spaces made one. */
export function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

function words(name: string): string[] {
  return name.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/**
 * What no two names in a book may share: their letters and digits, ignoring
 * case, spaces and punctuation, with full-width forms folded. So "ABC Sdn. Bhd."
 * and "abc sdn bhd" are the same name.
 */
export function nameKey(name: string): string {
  return words(name).join('') || cleanName(name).toLowerCase()
}

/** Words that say what kind of business it is rather than which one. */
const COMPANY_WORDS = new Set([
  'and',
  'berhad',
  'bhd',
  'co',
  'company',
  'corp',
  'corporation',
  'ent',
  'enterprise',
  'enterprises',
  'inc',
  'kedai',
  'limited',
  'llp',
  'ltd',
  'perniagaan',
  'plt',
  'pte',
  'sdn',
  'syarikat',
  'the',
])

/** The words that tell one business from another, run together. */
function core(name: string): string {
  const all = words(name)
  return all.filter(word => !COMPANY_WORDS.has(word)).join('') || all.join('')
}

/** Whether the letters of `short` appear in `long` in order, starting with its first. */
function isAbbreviation(short: string, long: string): boolean {
  if (short[0] !== long[0])
    return false
  let at = 0
  for (const char of long) {
    if (char === short[at])
      at++
    if (at === short.length)
      return true
  }
  return false
}

/** Edits to turn `a` into `b`, or `max + 1` once it is certain to be more than `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max)
    return max + 1
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1]
        ? 0
        : 1
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost)
      best = Math.min(best, current[j]!)
    }
    if (best > max)
      return max + 1
    previous = current
  }
  return previous[b.length]!
}

/**
 * How alike two names are, lower being closer, or null when they are not
 * alike: 0 the same name, 1 the same once words such as "Sdn Bhd" are set
 * aside, 2 one a shortening of the other, 3 a typing slip apart.
 */
function likeness(a: string, b: string): number | null {
  if (nameKey(a) === nameKey(b))
    return 0
  // Numbered branches, such as "Lim Brothers 1" and "Lim Brothers 2", are apart on purpose.
  const numbers = [a, b].map(name => name.normalize('NFKC').replace(/\D+/g, ''))
  if (numbers[0] && numbers[1] && numbers[0] !== numbers[1])
    return null
  const [short, long] = [
    core(a),
    core(b),
  ].sort((x, y) => x.length - y.length) as [string, string]
  if (short.length < 4)
    return null
  if (short === long)
    return 1
  if (short.length >= long.length * 0.6 && (long.includes(short) || isAbbreviation(short, long)))
    return 2
  const allowed = short.length >= 10
    ? 2
    : 1
  return distance(short, long, allowed) <= allowed
    ? 3
    : null
}

/** Names among `among` that may be the same business as `name`, most alike first. */
export function similarNames<T extends Named>(name: string, among: readonly T[], limit = 5): T[] {
  const found: { item: T, score: number }[] = []
  for (const item of among) {
    const score = likeness(name, item.name)
    if (score !== null)
      found.push({ item, score })
  }
  return found
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map(entry => entry.item)
}

/**
 * Names that contain every word of `query`, whatever the case, spacing and
 * punctuation. Names starting with the query come first, then those with a
 * word starting with it; otherwise the order of `among` is kept.
 */
export function searchNames<T extends Named>(query: string, among: readonly T[]): T[] {
  const parts = words(query)
  if (parts.length === 0)
    return []
  const whole = parts.join('')
  const ranked: { item: T, rank: number }[] = []
  for (const item of among) {
    const key = nameKey(item.name)
    if (!parts.every(part => key.includes(part)))
      continue
    const rank = key.startsWith(whole)
      ? 0
      : words(item.name).some(word => word.startsWith(parts[0]!))
        ? 1
        : 2
    ranked.push({ item, rank })
  }
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .map(entry => entry.item)
}
