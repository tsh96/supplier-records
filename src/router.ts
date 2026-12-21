import { createRouter, createWebHistory } from 'vue-router'
import { BOOK_INFO, bookOfSlug, BOOKS } from '../shared/books.ts'
import { bookPath, currentBook } from './lib/books.ts'
import { markTold } from './lib/errors.ts'
import { toast } from './lib/toast.ts'
import { ui } from './lib/ui.ts'
import HomeView from './views/HomeView.vue'

const slugs = BOOKS.map(book => BOOK_INFO[book].slug).join('|')

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: () => bookPath(currentBook()),
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./views/SettingsView.vue'),
    },
    {
      path: '/assistant',
      name: 'assistant',
      component: () => import('./views/AssistantView.vue'),
    },
    {
      path: '/assistant/changes/:id',
      name: 'assistant-changes',
      component: () => import('./views/AssistantChangesView.vue'),
      props: route => ({ id: route.params.id }),
    },
    {
      path: '/assistant/memory',
      name: 'assistant-memory',
      component: () => import('./views/AssistantMemoryView.vue'),
    },
    // Each book has the same pages: /suppliers, /customers/pending, /gov/<id>…
    {
      path: `/:book(${slugs})`,
      children: [
        { path: '', name: 'home', component: HomeView },
        // Phones use a book's home for its account list, so the overview gets its own address there.
        { path: 'overview', name: 'overview', component: HomeView },
        {
          path: 'pending',
          name: 'pending',
          component: () => import('./views/PendingView.vue'),
        },
        {
          path: 'statistics',
          name: 'statistics',
          component: () => import('./views/StatsView.vue'),
        },
        {
          path: ':id',
          name: 'account',
          component: () => import('./views/LedgerView.vue'),
          props: route => ({ id: route.params.id }),
        },
      ],
    },
    { path: '/:path(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

// After the page changes, not before, so the page being left never shows another book.
router.afterEach((to) => {
  const book = bookOfSlug(to.params.book)
  if (book)
    ui.book = book
})

// A page's code failed to download, offline or after a new version went live.
router.onError((error) => {
  markTold(error)
  toast('Could not open this page. Check the connection and try again.', { tone: 'error' })
})
