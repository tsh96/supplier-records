// The book a page shows, and the addresses of a book's pages.

import type { Book, BookInfo } from '../../shared/books.ts'
import { useRoute } from 'vue-router'
import { BOOK_INFO, bookOfSlug, isBook } from '../../shared/books.ts'
import { ui } from './ui.ts'

/** The book open now; Settings, which has none of its own, keeps the last one. */
export function currentBook(): Book {
  return isBook(ui.book)
    ? ui.book
    : 'supplier'
}

/**
 * The book of the page being set up. Pages are keyed by book, so a page that
 * shows another book is a new page and this never changes under it.
 */
export function useBook(): { book: Book, info: BookInfo } {
  const book = bookOfSlug(useRoute().params.book) ?? currentBook()
  return { book, info: BOOK_INFO[book] }
}

/** A page of a book: its home with no `page`, or `pending`, `statistics`, `overview`. */
export function bookPath(book: Book, page?: string): string {
  const base = `/${BOOK_INFO[book].slug}`
  return page
    ? `${base}/${page}`
    : base
}

/** An account's ledger, opened at `year` when given. */
export function accountPath(account: { id: string, book: Book }, year?: string): string {
  const path = `${bookPath(account.book)}/${account.id}`
  return year
    ? `${path}?year=${year}`
    : path
}

export function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}
