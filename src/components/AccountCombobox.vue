<script setup lang="ts">
import type { Book } from '../../shared/books.ts'
import type { AccountSummary } from '../../shared/types.ts'
import { useEventListener } from '@vueuse/core'
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import IconSearch from '~icons/lucide/search'
import { accountsByName } from '~/lib/store.ts'
import { BOOK_INFO } from '../../shared/books.ts'
import { searchNames } from '../../shared/names.ts'

const props = defineProps<{
  book: Book
  /** Accounts left out of the results, such as the one on screen. */
  exclude?: string[]
  placeholder: string
  /** Read out for the field, which has no visible label. */
  label: string
  /** Listed while nothing is typed, under `suggestionsLabel`. */
  suggestions?: AccountSummary[]
  suggestionsLabel?: string
  /** Results always show below the field, as in a dialog, rather than in a pop-up. */
  inline?: boolean
  /** Ctrl+K or ⌘K puts the cursor in the field from anywhere on the page; the hint shows the one usual here. */
  shortcut?: boolean
}>()

const emit = defineEmits<{ pick: [account: AccountSummary] }>()

const LIMIT = 50
const id = useId()
const input = useTemplateRef<HTMLInputElement>('input')
const query = ref('')
const focused = ref(false)
const active = ref(0)

const candidates = computed(() => {
  const all = accountsByName.value[props.book]
  return props.exclude?.length
    ? all.filter(account => !props.exclude!.includes(account.id))
    : all
})
const matches = computed(() => searchNames(query.value, candidates.value))
const typed = computed(() => query.value.trim() !== '')
const results = computed(() => typed.value
  ? matches.value.slice(0, LIMIT)
  : props.suggestions ?? [])
const expanded = computed(() => props.inline || focused.value)

watch(results, () => {
  active.value = 0
})

function optionId(index: number): string {
  return `${id}-option-${index}`
}

function move(step: 1 | -1): void {
  const count = results.value.length
  if (!count)
    return
  active.value = (active.value + step + count) % count
  void nextTick(() => document.getElementById(optionId(active.value))?.scrollIntoView({ block: 'nearest' }))
}

function pick(account: AccountSummary | undefined): void {
  if (!account)
    return
  emit('pick', account)
  query.value = ''
  if (!props.inline)
    input.value?.blur()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing)
    return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    move(event.key === 'ArrowDown'
      ? 1
      : -1)
  }
  else if (event.key === 'Enter') {
    event.preventDefault()
    pick(results.value[active.value])
  }
  else if (event.key === 'Escape' && !props.inline) {
    // Inside a dialog, Escape closes the dialog as usual.
    event.preventDefault()
    if (query.value)
      query.value = ''
    else
      input.value?.blur()
  }
}

const onMac = /Mac|iPhone|iPad/.test(navigator.platform)

/** Whether the field can take the keys now: shown, and not behind a dialog or the sliding sidebar. */
function reachable(field: HTMLInputElement): boolean {
  return field.getClientRects().length > 0
    && !field.closest('[inert]')
    && !document.querySelector('dialog[open]')
}

if (props.shortcut) {
  useEventListener(document, 'keydown', (event: KeyboardEvent) => {
    const field = input.value
    if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
      return
    // Otherwise the keys keep doing what the browser does with them.
    if (!field || !reachable(field))
      return
    event.preventDefault()
    field.focus()
    field.select()
  })
}

defineExpose({
  focus: () => input.value?.focus(),
})
</script>

<template>
  <div class="relative">
    <label class="relative block">
      <span class="sr-only">{{ label }}</span>
      <IconSearch class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
      <input
        ref="input"
        v-model="query"
        type="text"
        role="combobox"
        class="input pl-9"
        :class="{ 'pr-14': shortcut }"
        :placeholder="placeholder"
        autocomplete="off"
        spellcheck="false"
        aria-autocomplete="list"
        :aria-expanded="expanded"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="expanded && results.length ? optionId(active) : undefined"
        @focus="focused = true"
        @blur="focused = false"
        @keydown="onKeydown"
      >
      <kbd
        v-if="shortcut && !focused && !query"
        class="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-zinc-200 px-1.5 font-sans text-[11px] text-zinc-400 dark:border-zinc-700"
        aria-hidden="true"
      >{{ onMac ? '⌘K' : 'Ctrl K' }}</kbd>
    </label>

    <div
      v-show="expanded"
      :class="inline
        ? 'mt-2 rounded-lg border border-zinc-200 dark:border-zinc-700'
        : 'card absolute top-full right-0 z-30 mt-1 w-[min(24rem,calc(100vw-2rem))] shadow-lg'"
    >
      <p v-if="!typed && results.length && suggestionsLabel" class="px-3 pt-2.5 pb-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
        {{ suggestionsLabel }}
      </p>
      <!-- mousedown.prevent keeps the field focused, so a click lands before the list closes. -->
      <ul
        v-show="results.length"
        :id="`${id}-list`"
        role="listbox"
        :aria-label="label"
        class="overflow-y-auto overscroll-contain p-1"
        :class="inline ? 'max-h-60' : 'max-h-80'"
        @mousedown.prevent
      >
        <li
          v-for="(account, index) in results"
          :id="optionId(index)"
          :key="account.id"
          role="option"
          :aria-selected="index === active"
          class="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 text-sm"
          :class="index === active ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100' : 'text-zinc-700 dark:text-zinc-300'"
          @mousemove="active = index"
          @click="pick(account)"
        >
          <span class="min-w-0 flex-1 truncate">{{ account.name }}</span>
          <span
            v-if="account.pendingCount"
            class="shrink-0 text-[11px] font-medium text-amber-700 tabular dark:text-amber-400"
          >{{ account.pendingCount.toLocaleString() }}<span class="sr-only"> unpaid</span></span>
        </li>
      </ul>
      <p v-if="typed && !results.length" class="px-3 py-3 text-sm text-zinc-500 dark:text-zinc-400">
        No {{ BOOK_INFO[book].one }} matches “{{ query.trim() }}”.
      </p>
      <p v-else-if="typed && matches.length > LIMIT" class="border-t border-zinc-100 px-3 py-2 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        The first {{ LIMIT }} of {{ matches.length.toLocaleString() }}. Type more of the name to narrow it down.
      </p>
      <p v-else-if="!typed && !results.length" class="px-3 py-3 text-sm text-zinc-500 dark:text-zinc-400">
        Type part of a name to find a {{ BOOK_INFO[book].one }}.
      </p>
    </div>
  </div>
</template>
