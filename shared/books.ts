/** The books accounts are kept in. Each has its own accounts, totals and views. */
export const BOOKS = ['supplier', 'customer', 'government'] as const

export type Book = (typeof BOOKS)[number]

export interface BookInfo {
  id: Book
  /** The first part of the book's addresses, as in `/customers/…`. */
  slug: string
  title: string
  /** For tight spaces, such as the book switcher. */
  short: string
  /** What one account of the book is called, in lower case. */
  one: string
  many: string
}

export const BOOK_INFO: Record<Book, BookInfo> = {
  supplier: {
    id: 'supplier',
    slug: 'suppliers',
    title: 'Suppliers',
    short: 'Suppliers',
    one: 'supplier',
    many: 'suppliers',
  },
  customer: {
    id: 'customer',
    slug: 'customers',
    title: 'Customers',
    short: 'Customers',
    one: 'customer',
    many: 'customers',
  },
  government: {
    id: 'government',
    slug: 'gov',
    title: 'Government',
    short: 'Gov',
    one: 'customer',
    many: 'customers',
  },
}

export function isBook(value: unknown): value is Book {
  return typeof value === 'string' && (BOOKS as readonly string[]).includes(value)
}

export function bookOfSlug(slug: unknown): Book | undefined {
  return BOOKS.find(book => BOOK_INFO[book].slug === slug)
}
