import type { Book } from '../../shared/books.ts'
import { useLocalStorage } from '@vueuse/core'
import { reactive } from 'vue'

/** App-wide UI state that more than one view can open. */
export const ui = reactive({
  newAccountOpen: false,
  /** The book on screen, or the one last opened while Settings is. */
  book: useLocalStorage<Book>('account-records:book', 'supplier'),
})
