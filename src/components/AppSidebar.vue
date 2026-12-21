<script setup lang="ts">
import type { Book } from '../../shared/books.ts'
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import IconChart from '~icons/lucide/chart-column'
import IconHourglass from '~icons/lucide/hourglass'
import IconOverview from '~icons/lucide/layout-dashboard'
import IconPanelLeftClose from '~icons/lucide/panel-left-close'
import IconPlus from '~icons/lucide/plus'
import IconSearch from '~icons/lucide/search'
import IconSettings from '~icons/lucide/settings'
import IconAssistant from '~icons/lucide/sparkles'
import { accountPath, bookPath, currentBook } from '~/lib/books.ts'
import { plural } from '~/lib/format.ts'
import { useProgressive } from '~/lib/progressive.ts'
import { accountsByName, totals } from '~/lib/store.ts'
import { hideSidebar, ui } from '~/lib/ui.ts'
import { BOOK_INFO, BOOKS } from '../../shared/books.ts'
import { searchNames } from '../../shared/names.ts'
import SyncIndicator from './SyncIndicator.vue'

defineProps<{
  /** Open over the page rather than beside it. */
  over?: boolean
}>()

const route = useRoute()
const book = computed(() => currentBook())
const info = computed(() => BOOK_INFO[book.value])
const bookTotals = computed(() => totals.value[book.value])

/** Switching book keeps the kind of page open: Pending stays Pending. */
function switchTo(target: Book): string {
  const name = route.name
  return name === 'pending' || name === 'statistics' || name === 'overview'
    ? bookPath(target, name)
    : bookPath(target)
}

function bookTitle(target: Book): string {
  const count = totals.value[target].pendingCount
  return count
    ? `${BOOK_INFO[target].title}: ${plural(count, 'unpaid invoice')}`
    : BOOK_INFO[target].title
}

const query = ref('')
const accounts = computed(() => {
  const all = accountsByName.value[book.value]
  return query.value.trim()
    ? searchNames(query.value, all)
    : all
})
// Thousands of accounts render a few hundred at a time as the list scrolls.
const { limit, sentinel } = useProgressive({
  step: 200,
  reset: () => `${book.value}|${query.value}`,
})
const shown = computed(() => accounts.value.slice(0, limit.value))
const version = __APP_VERSION__
</script>

<template>
  <aside
    class="flex min-h-dvh flex-col border-zinc-200/80 md:min-h-0 md:border-r dark:border-zinc-800"
    :class="over ? 'bg-zinc-100 shadow-2xl dark:bg-zinc-900' : 'bg-zinc-100/70 dark:bg-zinc-900/50'"
  >
    <div class="flex h-14 shrink-0 items-center gap-2.5 px-4 pt-[env(safe-area-inset-top)] md:pr-3 md:pl-5">
      <img src="/favicon.svg" alt="" class="size-7">
      <span class="min-w-0 flex-1 truncate font-semibold tracking-tight">Account Records</span>
      <button
        type="button"
        class="btn btn-ghost btn-sm btn-icon max-md:hidden"
        :aria-label="over ? 'Close sidebar' : 'Hide sidebar'"
        :title="over ? 'Close sidebar' : 'Hide sidebar'"
        data-sidebar-toggle
        @click="hideSidebar"
      >
        <IconPanelLeftClose class="size-4" />
      </button>
    </div>

    <nav class="px-3 pb-3" aria-label="Books">
      <div class="flex rounded-lg bg-zinc-200/60 p-0.5 dark:bg-zinc-800">
        <RouterLink
          v-for="target in BOOKS"
          :key="target"
          :to="switchTo(target)"
          class="relative grid h-8 flex-1 place-items-center rounded-md px-2 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-indigo-500"
          :class="target === book
            ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-600 dark:text-white'
            : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'"
          :aria-current="target === book ? 'true' : undefined"
          :title="bookTitle(target)"
        >
          {{ BOOK_INFO[target].short }}
          <span v-if="target !== book && totals[target].pendingCount" class="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500" aria-hidden="true" />
        </RouterLink>
      </div>
    </nav>

    <nav class="space-y-0.5 px-3" :aria-label="info.title">
      <RouterLink :to="bookPath(book)" class="nav-link max-md:hidden">
        <IconOverview class="size-4 opacity-70" /> Overview
      </RouterLink>
      <RouterLink :to="bookPath(book, 'overview')" class="nav-link md:hidden">
        <IconOverview class="size-4 opacity-70" /> Overview
      </RouterLink>
      <RouterLink :to="bookPath(book, 'pending')" class="nav-link">
        <IconHourglass class="size-4 opacity-70" /> Pending
        <span
          v-if="bookTotals.pendingCount"
          class="ml-auto rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800 tabular dark:bg-amber-500/15 dark:text-amber-300"
          :title="`${bookTotals.pendingCount.toLocaleString()} unpaid invoices`"
        >{{ bookTotals.pendingCount.toLocaleString() }}</span>
      </RouterLink>
      <RouterLink :to="bookPath(book, 'statistics')" class="nav-link">
        <IconChart class="size-4 opacity-70" /> Statistics
      </RouterLink>
      <RouterLink to="/assistant" class="nav-link">
        <IconAssistant class="size-4 opacity-70" /> Assistant
      </RouterLink>
      <RouterLink to="/settings" class="nav-link">
        <IconSettings class="size-4 opacity-70" /> Settings
      </RouterLink>
    </nav>

    <div class="mt-6 flex items-center justify-between px-5 pr-3">
      <h2 class="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
        {{ info.title }} <span class="font-normal tabular">· {{ bookTotals.accounts.toLocaleString() }}</span>
      </h2>
      <button type="button" class="btn btn-ghost btn-sm -mr-1 gap-1 px-2" :aria-label="`New ${info.one}`" @click="ui.newAccountOpen = true">
        <IconPlus class="size-4" /> New
      </button>
    </div>
    <div v-if="bookTotals.accounts > 6" class="mt-1.5 px-3">
      <label class="relative block">
        <span class="sr-only">Find a {{ info.one }}</span>
        <IconSearch class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-400" />
        <input v-model="query" type="search" class="input h-8 pl-8 text-[13px]" :placeholder="`Find ${info.one}`">
      </label>
    </div>

    <!-- relative: the list clips its own screen-reader text, which would otherwise stretch the page. -->
    <ul class="relative mt-2 flex-1 space-y-px px-3 pb-3 md:overflow-y-auto" :aria-label="info.title">
      <li v-if="shown.some(account => account.pendingCount)" class="px-2.5 pb-0.5 text-right text-[11px] font-medium text-zinc-400 dark:text-zinc-500" aria-hidden="true">
        Unpaid
      </li>
      <li v-for="account in shown" :key="account.id">
        <RouterLink :to="accountPath(account)" class="nav-link font-normal">
          <span class="min-w-0 flex-1 truncate">{{ account.name }}</span>
          <span
            v-if="account.pendingCount"
            class="shrink-0 text-[11px] font-medium text-amber-700 tabular dark:text-amber-400"
          >{{ account.pendingCount.toLocaleString() }}<span class="sr-only"> unpaid</span></span>
        </RouterLink>
      </li>
      <li v-if="shown.length < accounts.length" :ref="sentinel" class="px-2.5 py-2 text-xs text-zinc-500" aria-hidden="true">
        …
      </li>
      <li v-if="accounts.length === 0" class="px-2.5 py-8 text-center text-sm text-zinc-500">
        <template v-if="query">
          No {{ info.one }} matches “{{ query }}”.
        </template>
        <template v-else>
          No {{ info.many }} yet.
          <button type="button" class="mt-2 block w-full font-medium text-indigo-600 hover:underline dark:text-indigo-400" @click="ui.newAccountOpen = true">
            Add your first {{ info.one }}
          </button>
        </template>
      </li>
    </ul>

    <div class="flex shrink-0 items-center justify-between border-t border-zinc-200/80 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
      <SyncIndicator />
      <span class="tabular">v{{ version }}</span>
    </div>
  </aside>
</template>
