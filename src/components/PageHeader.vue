<script setup lang="ts">
import { computed } from 'vue'
import IconArrowLeft from '~icons/lucide/arrow-left'
import IconPanelLeftOpen from '~icons/lucide/panel-left-open'
import { bookPath, currentBook } from '~/lib/books.ts'
import { showSidebar, sidebarDocked, ui } from '~/lib/ui.ts'
import { BOOK_INFO } from '../../shared/books.ts'

defineProps<{
  title: string
  subtitle?: string
  /** A small label above the title, such as the book. */
  eyebrow?: string
}>()

// The back button leads to the book's account list, the home screen on phones.
const book = computed(() => currentBook())
</script>

<template>
  <header class="flex flex-wrap items-center gap-x-3 gap-y-3">
    <RouterLink :to="bookPath(book)" class="btn btn-ghost btn-icon -ml-2 md:hidden" :aria-label="`Back to ${BOOK_INFO[book].title.toLowerCase()}`">
      <IconArrowLeft class="size-5" />
    </RouterLink>
    <!-- Where the sidebar is not beside the page, it opens from here. -->
    <button
      v-if="!sidebarDocked"
      type="button"
      class="btn btn-ghost btn-icon -ml-2 max-md:hidden"
      aria-label="Show sidebar"
      title="Show sidebar"
      aria-controls="app-sidebar"
      :aria-expanded="ui.sidebarOver"
      @click="showSidebar"
    >
      <IconPanelLeftOpen class="size-5" />
    </button>
    <div class="min-w-40 flex-1">
      <p v-if="eyebrow" class="mb-0.5 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
        {{ eyebrow }}
      </p>
      <h1 class="line-clamp-2 text-xl font-semibold tracking-tight break-words sm:text-2xl">
        {{ title }}
      </h1>
      <p v-if="subtitle" class="mt-0.5 truncate text-sm text-zinc-500 dark:text-zinc-400">
        {{ subtitle }}
      </p>
    </div>
    <div v-if="$slots.actions" class="flex items-center gap-1.5">
      <slot name="actions" />
    </div>
  </header>
</template>
