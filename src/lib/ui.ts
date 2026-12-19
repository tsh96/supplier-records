import type { Book } from '../../shared/books.ts'
import { useLocalStorage, useMediaQuery } from '@vueuse/core'
import { computed, reactive } from 'vue'

/**
 * Wide enough for the 16rem sidebar and the ledger table side by side. Below
 * this the sidebar slides over the page instead, so the table keeps its room.
 */
const roomForSidebar = useMediaQuery('(min-width: 1280px)')

/** App-wide UI state that more than one view can open. */
export const ui = reactive({
  newAccountOpen: false,
  /** The book on screen, or the one last opened while Settings is. */
  book: useLocalStorage<Book>('account-records:book', 'supplier'),
  /** Hidden by choice on a screen with room for it. */
  sidebarHidden: useLocalStorage('account-records:sidebar-hidden', false),
  /** Open over the page, where it is not kept beside it. */
  sidebarOver: false,
  /** Accounts opened lately, of every book, the latest first. */
  recentAccounts: useLocalStorage<string[]>('account-records:recent-accounts', []),
})

/** Notes that an account was opened, for the list of recent ones. */
export function rememberAccount(id: string): void {
  ui.recentAccounts = [
    id,
    ...ui.recentAccounts.filter(other => other !== id),
  ].slice(0, 20)
}

/** The sidebar sits beside the page, rather than sliding over it when asked for. */
export const sidebarDocked = computed(() => roomForSidebar.value && !ui.sidebarHidden)

export function showSidebar(): void {
  if (roomForSidebar.value)
    ui.sidebarHidden = false
  else
    ui.sidebarOver = true
}

export function hideSidebar(): void {
  if (sidebarDocked.value)
    ui.sidebarHidden = true
  ui.sidebarOver = false
}
