<script setup lang="ts">
import type { BackupSummary, ParsedBackup } from '../../shared/backup.ts'
import type { Book } from '../../shared/books.ts'
import { computed, ref, useTemplateRef } from 'vue'
import IconWarning from '~icons/lucide/circle-exclamation-point'
import IconDownload from '~icons/lucide/download'
import IconFileUp from '~icons/lucide/file-up'
import IconLogOut from '~icons/lucide/log-out'
import AppSpinner from '~/components/AppSpinner.vue'
import PageHeader from '~/components/PageHeader.vue'
import ProgressBar from '~/components/ProgressBar.vue'
import SegmentedControl from '~/components/SegmentedControl.vue'
import { ApiError } from '~/lib/api.ts'
import { capitalize } from '~/lib/books.ts'
import { confirm } from '~/lib/confirm.ts'
import { formatCents, formatDate, plural } from '~/lib/format.ts'
import { signOut, sync, totals } from '~/lib/store.ts'
import { toast } from '~/lib/toast.ts'
import { importBackup, downloadBackup as readBackup } from '~/lib/transfer.ts'
import { checkSnapshot, inBook, parseBackup, summarize } from '../../shared/backup.ts'
import { BOOK_INFO, BOOKS } from '../../shared/books.ts'

const version = __APP_VERSION__
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

// Backup

const downloading = ref(false)
const downloaded = ref({ done: 0, total: 0 })

function stamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`
}

function percent(progress: { done: number, total: number }): string {
  return progress.total
    ? `${Math.floor((progress.done / progress.total) * 100)}%`
    : ''
}

function fraction(progress: { done: number, total: number }): number | null {
  return progress.total
    ? progress.done / progress.total
    : null
}

async function downloadBackup(): Promise<void> {
  downloading.value = true
  downloaded.value = { done: 0, total: 0 }
  try {
    const blob = await readBackup(progress => downloaded.value = progress)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `account-records ${stamp(new Date())}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  catch (error) {
    toast(error instanceof Error
      ? error.message
      : 'Download failed.', { tone: 'error' })
  }
  finally {
    downloading.value = false
  }
}

// Import

const fileInput = useTemplateRef<HTMLInputElement>('file')
const fileName = ref('')
const parsed = ref<ParsedBackup | null>(null)
const summary = ref<BackupSummary | null>(null)
const parseError = ref('')
const importing = ref(false)
const imported = ref({ done: 0, total: 0 })
/** Every chunk is sent; the server is swapping the data in. */
const finishing = computed(() => importing.value && imported.value.total > 0 && imported.value.done >= imported.value.total)
/** A large file takes a moment to read and check. */
const reading = ref(false)

const KIND_LABELS = {
  'v3': 'Account Records backup, every book',
  'v2': 'Supplier Records backup (v2)',
  'legacy-suppliers': 'Old supplier app backup (v1)',
  'legacy-customers': 'Old customer app backup (v1)',
} as const
const kindLabel = computed(() => parsed.value
  ? KIND_LABELS[parsed.value.kind]
  : '')

/** The book a single-book file goes into; the file suggests one. */
const target = ref<Book>('supplier')
const targetInfo = computed(() => BOOK_INFO[target.value])
const bookOptions = BOOKS.map(book => ({ value: book, label: BOOK_INFO[book].title }))

function describe(book: Book, accounts: number, records: number): string {
  return `${plural(accounts, BOOK_INFO[book].one, BOOK_INFO[book].many)} and ${plural(records, 'record')}`
}

async function onFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  parsed.value = null
  summary.value = null
  parseError.value = ''
  if (!file)
    return
  fileName.value = file.name
  reading.value = true
  try {
    const text = await file.text()
    // Let the reading state paint before parsing holds up the page.
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
    const result = parseBackup(JSON.parse(text))
    const problem = checkSnapshot(result.snapshot)
    if (problem)
      throw new Error(`This file cannot be imported: ${problem}`)
    parsed.value = result
    summary.value = summarize(result.snapshot)
    if (result.book)
      target.value = result.book
  }
  catch (error) {
    parseError.value = error instanceof SyntaxError
      ? 'This file is not valid JSON.'
      : (error as Error).message
  }
  finally {
    reading.value = false
  }
}

function resetImport(): void {
  parsed.value = null
  summary.value = null
  parseError.value = ''
  fileName.value = ''
  if (fileInput.value)
    fileInput.value.value = ''
}

async function runImport(): Promise<void> {
  const file = parsed.value
  const counts = summary.value
  if (!file || !counts)
    return
  const book = file.book
    ? target.value
    : null
  let ok: boolean
  if (book) {
    const now = totals.value[book]
    const others = BOOKS.filter(b => b !== book).map(b => BOOK_INFO[b].title).join(' and ')
    ok = await confirm({
      title: `Replace ${BOOK_INFO[book].title}?`,
      message: `The ${describe(book, now.accounts, now.records)} in ${BOOK_INFO[book].title} now are replaced by the ${describe(book, counts.accounts, counts.records)} in this file, on every device. ${others} stay as they are.`,
      confirmLabel: `Replace ${BOOK_INFO[book].title}`,
      danger: true,
    })
  }
  else {
    const now = BOOKS.map(b => `${totals.value[b].accounts.toLocaleString('en-US')} ${BOOK_INFO[b].title.toLowerCase()}`).join(', ')
    ok = await confirm({
      title: 'Replace all data?',
      message: `Everything stored now (${now}) is replaced by the ${plural(counts.accounts, 'account')} and ${plural(counts.records, 'record')} in this file, in every book and on every device.`,
      confirmLabel: 'Replace all data',
      danger: true,
    })
  }
  if (!ok)
    return
  importing.value = true
  imported.value = { done: 0, total: 0 }
  try {
    const snapshot = book
      ? inBook(file.snapshot, book)
      : file.snapshot
    await importBackup(snapshot, book, progress => imported.value = progress)
    toast(book
      ? `Imported ${describe(book, counts.accounts, counts.records)} into ${BOOK_INFO[book].title}`
      : `Imported ${plural(counts.accounts, 'account')} and ${plural(counts.records, 'record')}`, { tone: 'success' })
    resetImport()
  }
  catch (error) {
    toast(error instanceof ApiError
      ? `Import failed: ${error.message}`
      : 'Import failed.', { tone: 'error' })
  }
  finally {
    importing.value = false
  }
}

// Session

async function onSignOut(): Promise<void> {
  if (sync.pending > 0) {
    const ok = await confirm({
      title: 'Sign out with unsaved changes?',
      message: `${plural(sync.pending, 'change')} has not reached the server yet and will be lost.`,
      confirmLabel: 'Sign out anyway',
      danger: true,
    })
    if (!ok)
      return
  }
  await signOut()
}
</script>

<template>
  <div class="mx-auto max-w-3xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
    <PageHeader title="Settings" />

    <section class="card mt-5 p-5">
      <h2 class="font-semibold">
        Backup
      </h2>
      <p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Download every book (suppliers, customers and government) as one JSON file. Keep one before large changes.
      </p>
      <button type="button" class="btn btn-secondary mt-4" :disabled="downloading" @click="downloadBackup">
        <AppSpinner v-if="downloading" class="size-4" />
        <IconDownload v-else class="size-4" />
        {{ downloading ? `Preparing… ${percent(downloaded)}` : 'Download backup' }}
      </button>
      <ProgressBar v-if="downloading" class="mt-3 max-w-sm" :value="fraction(downloaded)" label="Preparing the backup">
        <template v-if="downloaded.total">
          {{ downloaded.done.toLocaleString('en-US') }} of {{ downloaded.total.toLocaleString('en-US') }} records
        </template>
        <template v-else>
          Starting…
        </template>
      </ProgressBar>
    </section>

    <section class="card mt-4 p-5">
      <h2 class="font-semibold">
        Import or migrate
      </h2>
      <p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Restore a backup from this app, which replaces every book. Or bring over the file from an old app's
        <strong class="font-medium text-zinc-700 dark:text-zinc-300">Backup</strong> button (the supplier, customer or government app),
        which replaces the one book it goes into.
      </p>
      <p class="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
        Old-app dates are read in this device's time zone ({{ timeZone }}). Import from a device set to the time zone the records were entered in.
      </p>

      <label class="btn btn-secondary mt-4" :class="{ 'pointer-events-none opacity-50': reading || importing }">
        <AppSpinner v-if="reading" class="size-4" />
        <IconFileUp v-else class="size-4" />
        {{ reading ? 'Reading file…' : 'Choose file…' }}
        <input ref="file" type="file" accept="application/json,.json" class="sr-only" :disabled="reading || importing" @change="onFile">
      </label>
      <span v-if="fileName" class="ml-3 text-sm text-zinc-500">{{ fileName }}</span>
      <p v-if="reading" class="sr-only" role="status">
        Reading and checking {{ fileName }}…
      </p>

      <p v-if="parseError" class="mt-3 flex items-center gap-1.5 text-sm text-red-600 dark:text-red-400">
        <IconWarning class="size-4" /> {{ parseError }}
      </p>

      <div v-if="parsed && summary" class="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-700 dark:bg-zinc-800/40">
        <p class="text-sm font-medium">
          {{ kindLabel }}
        </p>
        <div v-if="parsed.book" class="mt-3">
          <p class="label">
            Import into
          </p>
          <SegmentedControl v-model="target" class="mt-1.5" :options="bookOptions" label="Import into" />
          <p v-if="parsed.kind === 'legacy-customers'" class="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            The old customer and government apps save the same kind of file. Pick the book this one belongs to.
          </p>
        </div>
        <dl class="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <template v-if="parsed.book">
            <div>
              <dt class="label">
                {{ capitalize(targetInfo.many) }}
              </dt>
              <dd class="font-medium tabular">
                {{ summary.accounts.toLocaleString('en-US') }}
              </dd>
            </div>
            <div>
              <dt class="label">
                Records
              </dt>
              <dd class="font-medium tabular">
                {{ summary.records.toLocaleString('en-US') }}
              </dd>
            </div>
          </template>
          <div v-for="book in parsed.book ? [] : BOOKS" :key="book">
            <dt class="label">
              {{ BOOK_INFO[book].title }}
            </dt>
            <dd class="font-medium tabular">
              {{ summary.books[book].accounts.toLocaleString('en-US') }}
              <span class="font-normal text-zinc-500 dark:text-zinc-400">· {{ plural(summary.books[book].records, 'record') }}</span>
            </dd>
          </div>
          <div>
            <dt class="label">
              Dates
            </dt>
            <dd class="font-medium tabular">
              {{ summary.firstDate ? `${formatDate(summary.firstDate)} – ${formatDate(summary.lastDate)}` : '—' }}
            </dd>
          </div>
          <div>
            <dt class="label">
              Invoiced
            </dt>
            <dd class="font-medium tabular">
              {{ formatCents(summary.invoiced) }}
            </dd>
          </div>
          <div>
            <dt class="label">
              Paid by cheque
            </dt>
            <dd class="font-medium tabular">
              {{ formatCents(summary.paid) }}
            </dd>
          </div>
        </dl>
        <p class="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
          Check these totals against the old app's Statistics (All, Invoice and Cheque) before and after importing.
        </p>
        <ul v-if="parsed.warnings.length" class="mt-3 space-y-1 text-xs text-amber-800 dark:text-amber-300">
          <li v-for="warning in parsed.warnings.slice(0, 20)" :key="warning" class="flex gap-1.5">
            <IconWarning class="mt-px size-3.5 shrink-0" /> {{ warning }}
          </li>
          <li v-if="parsed.warnings.length > 20">
            …and {{ parsed.warnings.length - 20 }} more.
          </li>
        </ul>
        <div class="mt-4 flex flex-wrap gap-2">
          <button type="button" class="btn btn-danger" :disabled="importing" @click="runImport">
            <AppSpinner v-if="importing" class="size-4" />
            {{ importing ? (finishing ? 'Finishing…' : `Importing… ${percent(imported)}`) : parsed.book ? `Replace ${targetInfo.title} with this file` : 'Replace all data with this file' }}
          </button>
          <button type="button" class="btn btn-ghost" :disabled="importing" @click="resetImport">
            Cancel
          </button>
        </div>
        <ProgressBar v-if="importing" class="mt-3" :value="finishing ? null : fraction(imported)" label="Importing">
          <template v-if="finishing">
            Swapping in the new data…
          </template>
          <template v-else-if="!imported.total">
            Starting…
          </template>
          <template v-else>
            Sent {{ imported.done.toLocaleString('en-US') }} of {{ imported.total.toLocaleString('en-US') }} {{ parsed.book ? targetInfo.many : 'accounts' }} and records. Keep this page open.
          </template>
        </ProgressBar>
      </div>
    </section>

    <section class="card mt-4 p-5">
      <h2 class="font-semibold">
        This device
      </h2>
      <p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Signing out removes the cached copy of your data from this browser. Your data stays on the server.
      </p>
      <button type="button" class="btn btn-secondary mt-4" @click="onSignOut">
        <IconLogOut class="size-4" /> Sign out
      </button>
    </section>

    <p class="mt-6 text-center text-xs text-zinc-400 tabular">
      Account Records v{{ version }} · Data stored in Cloudflare D1
    </p>
  </div>
</template>
