<script setup lang="ts">
import type { MemoryAlias, MemoryNote, MemoryView, NoteScope } from '../../shared/agent.ts'
import { until } from '@vueuse/core'
import { computed, onMounted, ref } from 'vue'
import IconPencil from '~icons/lucide/pencil'
import IconPlus from '~icons/lucide/plus'
import IconX from '~icons/lucide/x'
import AppSpinner from '~/components/AppSpinner.vue'
import AssistantHeader from '~/components/AssistantHeader.vue'
import BaseDialog from '~/components/BaseDialog.vue'
import SegmentedControl from '~/components/SegmentedControl.vue'
import { addNote, BOOK_NAMES, deleteAlias, deleteNote, editNote, getMemory, undoMemory } from '~/lib/agent.ts'
import { ApiError } from '~/lib/api.ts'
import { dismissToast, toast } from '~/lib/toast.ts'
import { BOOKS } from '../../shared/books.ts'

const memory = ref<MemoryView | null>(null)
const loadError = ref('')
const tab = ref<'rules' | 'aliases'>('rules')

function problem(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Something went wrong. Try again.'
}

onMounted(async () => {
  try {
    memory.value = await getMemory()
  }
  catch (error) {
    loadError.value = problem(error)
  }
})

const notes = computed(() => memory.value?.notes ?? [])
const aliases = computed(() => memory.value?.aliases ?? [])
const tabs = computed(() => [
  { value: 'rules' as const, label: `Rules · ${notes.value.filter(note => note.status === 'active').length}` },
  { value: 'aliases' as const, label: `Other names · ${aliases.value.length}` },
])

const dayFormat = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

function day(at: number): string {
  return new Date(at).toDateString() === new Date().toDateString()
    ? 'today'
    : dayFormat.format(at)
}

const SCOPE_NAMES: Record<NoteScope, string> = { all: 'All books', ...BOOK_NAMES }

function noteMeta(note: MemoryNote): string {
  const parts = [
    SCOPE_NAMES[note.scope],
    `${note.basis ? 'Learned' : 'Written'} ${day(note.updatedAt)}`,
  ]
  if (note.usedAt)
    parts.push(`last used ${day(note.usedAt)}`)
  return parts.join(' · ')
}

const ALIAS_SOURCES: Record<MemoryAlias['source'], string> = {
  assistant: 'Confirmed by you',
  user: 'Added by you',
  rename: 'Kept from a rename',
  merge: 'Kept from a merge',
}

/**
 * The change on its way to the server, by what it is made to, such as
 * `alias:<id>`. One at a time: each answer is the whole memory, so an earlier
 * one coming in late would bring back what a later one changed.
 */
const working = ref('')

/** Runs a change, then offers to undo it, as the memory log keeps every change. */
async function change(on: string, run: () => Promise<MemoryView>, done: string): Promise<boolean> {
  if (working.value)
    return false
  working.value = on
  try {
    memory.value = await run()
    const entry = memory.value.log[0]
    toast(done, entry
      ? {
          action: {
            label: 'Undo',
            run: () => void undoFromToast(entry.id),
          },
        }
      : {})
    return true
  }
  catch (error) {
    toast(problem(error), { tone: 'error' })
    return false
  }
  finally {
    working.value = ''
  }
}

async function undo(logId: number): Promise<void> {
  if (working.value)
    return
  working.value = `log:${logId}`
  try {
    memory.value = await undoMemory(logId)
    toast('Undone')
  }
  catch (error) {
    toast(problem(error), { tone: 'error' })
  }
  finally {
    working.value = ''
  }
}

/** The change's own line may be out of sight, so the wait shows where the button was. */
async function undoFromToast(logId: number): Promise<void> {
  const waiting = toast('Undoing…', { duration: 60_000 })
  // Its button is gone by now, so it takes its turn after a change still on its way.
  await until(working).toBe('')
  await undo(logId)
  dismissToast(waiting)
}

// Writing a rule

const editing = ref<MemoryNote | null>(null)
const dialogOpen = ref(false)
const text = ref('')
const scope = ref<NoteScope>('all')
const saving = computed(() => working.value === 'note')
const deleting = computed(() => working.value === 'note:delete')
const scopes = [
  { value: 'all' as const, label: 'All' },
  ...BOOKS.map(book => ({ value: book, label: BOOK_NAMES[book] })),
]

function openNote(note: MemoryNote | null): void {
  editing.value = note
  text.value = note?.text ?? ''
  scope.value = note?.scope ?? 'all'
  dialogOpen.value = true
}

async function saveNote(): Promise<void> {
  if (!text.value.trim())
    return
  const note = editing.value
  const ok = await change(
    'note',
    () => note
      ? editNote(note.id, { text: text.value, scope: scope.value })
      : addNote(text.value, scope.value),
    note
      ? 'Rule changed'
      : 'Rule added',
  )
  if (ok)
    dialogOpen.value = false
}

async function removeNote(): Promise<void> {
  const note = editing.value
  if (!note)
    return
  if (await change('note:delete', () => deleteNote(note.id), 'Rule deleted'))
    dialogOpen.value = false
}
</script>

<template>
  <div class="flex min-h-dvh flex-col bg-zinc-50 dark:bg-zinc-950">
    <AssistantHeader title="Memory" subtitle="What the assistant follows when reading your ledgers" back="/assistant" back-label="Back to chat" />

    <div v-if="loadError" class="m-auto max-w-xs p-4 text-center text-sm">
      {{ loadError }}
    </div>
    <div v-else-if="!memory" class="m-auto" role="status">
      <AppSpinner class="size-5 text-zinc-400" />
      <span class="sr-only">Loading</span>
    </div>

    <div v-else class="mx-auto flex w-full max-w-xl flex-col gap-4 p-4">
      <div class="flex items-center gap-2">
        <SegmentedControl v-model="tab" :options="tabs" label="Kind of memory" />
        <button v-if="tab === 'rules'" type="button" class="btn btn-ghost ml-auto gap-1" :disabled="!!working" @click="openNote(null)">
          <IconPlus class="size-4" /> New rule
        </button>
      </div>

      <section v-if="tab === 'rules'" class="flex flex-col gap-2" aria-label="Rules">
        <p v-if="notes.length === 0" class="rounded-2xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
          No rules yet. When the assistant asks how your ledgers are written or which book an account belongs in, it keeps your answers here.
        </p>
        <div
          v-for="note in notes"
          :key="note.id"
          class="flex gap-1 rounded-2xl border py-3 pr-1 pl-3.5"
          :class="note.status === 'active'
            ? 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900'
            : 'border-dashed border-zinc-300 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-400'"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <p class="break-words">
              <span v-if="note.status === 'retired'" class="mr-1.5 rounded-full bg-zinc-200 px-2 py-px text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">Outdated</span>
              {{ note.text }}
            </p>
            <p class="text-xs text-zinc-500 dark:text-zinc-400">
              {{ note.status === 'retired' && note.retiredReason ? note.retiredReason : noteMeta(note) }}
            </p>
          </div>
          <button type="button" class="btn btn-ghost size-11 shrink-0 rounded-xl px-0" :aria-label="`Edit or delete: ${note.text}`" :disabled="!!working" @click="openNote(note)">
            <IconPencil class="size-4" />
          </button>
        </div>
      </section>

      <section v-else aria-label="Other names">
        <p v-if="aliases.length === 0" class="rounded-2xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
          No other names yet. When a short name on a photo is matched to an account, or an account is renamed or merged, the other name is kept here.
        </p>
        <ul v-else class="flex flex-col divide-y divide-zinc-100 rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          <li v-for="alias in aliases" :key="alias.id" class="flex items-center gap-1 py-2.5 pr-1 pl-3.5">
            <div class="flex min-w-0 flex-1 flex-col">
              <p class="break-words">
                <span class="font-semibold">{{ alias.alias }}</span> → {{ alias.accountName }}
              </p>
              <p class="text-xs text-zinc-500 dark:text-zinc-400">
                {{ BOOK_NAMES[alias.book] }} · {{ ALIAS_SOURCES[alias.source] }}
              </p>
            </div>
            <button type="button" class="btn btn-ghost size-11 shrink-0 rounded-xl px-0" :aria-label="working === `alias:${alias.id}` ? `Deleting ${alias.alias}…` : `Delete ${alias.alias}`" :disabled="!!working" @click="change(`alias:${alias.id}`, () => deleteAlias(alias.id), `Deleted ${alias.alias}`)">
              <AppSpinner v-if="working === `alias:${alias.id}`" class="size-4" />
              <IconX v-else class="size-4" />
            </button>
          </li>
        </ul>
      </section>

      <section v-if="memory.log.length" class="flex flex-col gap-0.5">
        <h2 class="mb-1 text-[13px] font-semibold text-zinc-600 dark:text-zinc-400">
          Recent changes
        </h2>
        <div v-for="entry in memory.log.slice(0, 10)" :key="entry.id" class="flex items-center gap-2 text-[13px]">
          <span class="min-w-0 flex-1" :class="{ 'text-zinc-500 line-through': entry.undone }">
            {{ timeFormat.format(entry.at) }} · {{ entry.actor === 'assistant' ? 'Assistant' : 'You' }} · {{ entry.text }}
          </span>
          <span v-if="entry.undone" class="shrink-0 text-zinc-500">Undone</span>
          <button v-else type="button" class="btn btn-ghost h-11 shrink-0 px-2.5 font-semibold text-indigo-600 dark:text-indigo-400" :disabled="!!working" @click="undo(entry.id)">
            <AppSpinner v-if="working === `log:${entry.id}`" class="size-3.5" />
            {{ working === `log:${entry.id}` ? 'Undoing…' : 'Undo' }}
          </button>
        </div>
      </section>
    </div>

    <BaseDialog v-model:open="dialogOpen" :title="editing ? 'Edit rule' : 'New rule'" description="Write it in your own words, such as “In the sales book, the Tarikh column is the invoice date”.">
      <form id="note-form" class="flex flex-col gap-3" @submit.prevent="saveNote">
        <label class="flex flex-col gap-1">
          <span class="label">Rule</span>
          <textarea v-model="text" rows="3" maxlength="500" class="input h-auto py-2" required />
        </label>
        <div class="flex flex-col gap-1">
          <span class="label">Applies to</span>
          <SegmentedControl v-model="scope" :options="scopes" label="Which book it applies to" class="self-start" />
        </div>
      </form>
      <template #footer>
        <button v-if="editing" type="button" class="btn btn-ghost mr-auto text-red-600 dark:text-red-400" :disabled="!!working" @click="removeNote">
          <AppSpinner v-if="deleting" class="size-4" />
          {{ deleting ? 'Deleting…' : 'Delete' }}
        </button>
        <button type="button" class="btn btn-secondary" @click="dialogOpen = false">
          Cancel
        </button>
        <button type="submit" form="note-form" class="btn btn-primary" :disabled="!!working || !text.trim()">
          <AppSpinner v-if="saving" class="size-4" />
          {{ saving ? 'Saving…' : 'Save' }}
        </button>
      </template>
    </BaseDialog>
  </div>
</template>
