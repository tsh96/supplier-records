<script setup lang="ts">
import type { ChangeItem, ChangeList, CreateRecordChange, RecordFieldKey, UpdateRecordChange } from '../../shared/agent.ts'
import type { Book } from '../../shared/books.ts'
import type { RecordFields } from '../../shared/types.ts'
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import IconArrowDown from '~icons/lucide/arrow-down'
import IconBookmark from '~icons/lucide/bookmark'
import IconCircleCheck from '~icons/lucide/circle-check'
import IconCircleX from '~icons/lucide/circle-x'
import IconTriangleAlert from '~icons/lucide/triangle-alert'
import AppSpinner from '~/components/AppSpinner.vue'
import AssistantHeader from '~/components/AssistantHeader.vue'
import DateInput from '~/components/DateInput.vue'
import MoneyInput from '~/components/MoneyInput.vue'
import { applyChangeList, BOOK_NAMES, cancelChangeList, getChangeList, shortDate } from '~/lib/agent.ts'
import { ApiError } from '~/lib/api.ts'
import { accountPath } from '~/lib/books.ts'
import { confirm } from '~/lib/confirm.ts'
import { formatCents, plural } from '~/lib/format.ts'
import { refresh, settle } from '~/lib/store.ts'
import { toast } from '~/lib/toast.ts'
import { FIELD_LABELS } from '../../shared/agent.ts'

const props = defineProps<{ id: string }>()
const router = useRouter()

type RecordItem = CreateRecordChange | UpdateRecordChange
type AccountItem = Exclude<ChangeItem, RecordItem>

const list = ref<ChangeList | null>(null)
const loadError = ref('')
/** The changes the user keeps; all of them to begin with. */
const kept = ref(new Set<string>())
/** New values the user gave, by change. */
const edits = reactive<Record<string, Partial<RecordFields>>>({})

onMounted(async () => {
  try {
    list.value = await getChangeList(props.id)
    kept.value = new Set(list.value.items.map(item => item.id))
  }
  catch (error) {
    loadError.value = error instanceof ApiError
      ? error.message
      : 'Couldn\'t open this change list.'
  }
})

const items = computed(() => list.value?.items ?? [])
const accountItems = computed(() => items.value.filter((item): item is AccountItem => !('recordId' in item)))

interface Group {
  accountId: string
  accountName: string
  book: Book
  items: RecordItem[]
}

const groups = computed(() => {
  const byAccount = new Map<string, Group>()
  for (const item of items.value) {
    if (!('recordId' in item))
      continue
    const group = byAccount.get(item.accountId) ?? {
      accountId: item.accountId,
      accountName: item.accountName,
      book: item.book,
      items: [],
    }
    group.items.push(item)
    byAccount.set(item.accountId, group)
  }
  return [
    ...byAccount.values(),
  ]
})

const unsure = computed(() => items.value.reduce((sum, item) => sum + ('unsure' in item
  ? item.unsure.length
  : 0), 0))

/** A new account the record goes in, if it is one. */
function newAccountOf(item: RecordItem): AccountItem | undefined {
  return accountItems.value.find(other => other.kind === 'create_account' && other.accountId === item.accountId)
}

function toggle(item: ChangeItem): void {
  const next = new Set(kept.value)
  if (next.has(item.id)) {
    next.delete(item.id)
    // Records cannot go in an account that is not made.
    if (item.kind === 'create_account') {
      for (const other of items.value) {
        if ('recordId' in other && other.accountId === item.accountId)
          next.delete(other.id)
      }
    }
  }
  else {
    next.add(item.id)
    const account = 'recordId' in item
      ? newAccountOf(item)
      : undefined
    if (account)
      next.add(account.id)
  }
  kept.value = next
}

// Values

function valueOf(item: RecordItem, key: RecordFieldKey): RecordFields[RecordFieldKey] {
  const edited = edits[item.id]?.[key]
  if (edited !== undefined)
    return edited
  if (item.kind === 'create_record')
    return item.fields[key]
  return item.set[key] ?? item.current[key]
}

function amountOf(item: RecordItem, key: RecordFieldKey): number {
  return valueOf(item, key) as number
}

function dateOf(item: RecordItem, key: RecordFieldKey): string | null {
  return valueOf(item, key) as string | null
}

function setValue(item: RecordItem, key: RecordFieldKey, value: RecordFields[RecordFieldKey]): void {
  const edit: Partial<RecordFields> = { [key]: value }
  // A payment of the whole invoice stays the whole invoice when the invoice amount is corrected.
  const paymentShown = item.kind === 'create_record' || 'chequeAmount' in item.set
  const paidInFull = valueOf(item, 'chequeAmount') === valueOf(item, 'invoiceAmount') && valueOf(item, 'chequeAmount') !== 0
  if (key === 'invoiceAmount' && paymentShown && paidInFull && !isUnsure(item, 'chequeAmount'))
    edit.chequeAmount = value as number
  edits[item.id] = {
    ...edits[item.id],
    ...edit,
  }
}

function isUnsure(item: RecordItem, key: RecordFieldKey): boolean {
  return item.unsure.some(entry => entry.field === key)
}

function shown(key: RecordFieldKey, value: unknown): string {
  if (key === 'invoiceAmount' || key === 'chequeAmount')
    return `RM ${formatCents(value as number)}`
  if (key === 'invoiceDate' || key === 'chequeDate') {
    return value
      ? shortDate(value as string)
      : 'blank'
  }
  return value === ''
    ? 'blank'
    : String(value)
}

/** "Paid 5/3/2026 · EFT", with the amount when it is not the whole invoice. */
function paymentLine(item: RecordItem): string {
  const date = valueOf(item, 'chequeDate') as string | null
  if (!date)
    return 'Unpaid'
  const reference = valueOf(item, 'chequeNo') as string
  const paid = amountOf(item, 'chequeAmount')
  return [
    `Paid ${shortDate(date)}`,
    reference,
    paid === amountOf(item, 'invoiceAmount')
      ? ''
      : `RM ${formatCents(paid)}`,
  ].filter(Boolean).join(' · ')
}

function changedKeys(item: UpdateRecordChange): RecordFieldKey[] {
  return Object.keys(item.set) as RecordFieldKey[]
}

const AMOUNTS = new Set<RecordFieldKey>(['invoiceAmount', 'chequeAmount'])
const DATES = new Set<RecordFieldKey>(['invoiceDate', 'chequeDate'])

// Confirming

const saving = ref(false)
const cancelling = ref(false)

async function confirmList(): Promise<void> {
  if (!list.value || saving.value || cancelling.value)
    return
  saving.value = true
  try {
    // Edits made in the app first, so the assistant's changes check against them.
    await settle()
    const skip = items.value.filter(item => !kept.value.has(item.id)).map(item => item.id)
    const keptEdits = Object.fromEntries(Object.entries(edits).filter(([id]) => kept.value.has(id)))
    list.value = await applyChangeList(list.value.id, { skip, edits: keptEdits })
    window.scrollTo({ top: 0 })
    void refresh()
  }
  catch (error) {
    toast(error instanceof ApiError
      ? error.message
      : 'Couldn\'t save. Try again.', { tone: 'error' })
  }
  finally {
    saving.value = false
  }
}

async function cancelList(): Promise<void> {
  if (!list.value || saving.value || cancelling.value)
    return
  const sure = await confirm({
    title: 'Cancel this change list?',
    message: 'None of its changes will be saved. The assistant will know you cancelled it.',
    confirmLabel: 'Cancel list',
    cancelLabel: 'Keep it',
    danger: true,
  })
  if (!sure)
    return
  cancelling.value = true
  try {
    const cancelled = await cancelChangeList(list.value.id)
    // Staying here because the chat could not open, show the list as it now is.
    await router.push('/assistant').catch(() => {
      list.value = cancelled
    })
  }
  catch (error) {
    toast(error instanceof ApiError
      ? error.message
      : 'Couldn\'t cancel. Try again.', { tone: 'error' })
  }
  finally {
    cancelling.value = false
  }
}

// The result

const results = computed(() => {
  const all = list.value?.results ?? {}
  const failed = items.value.filter(item => all[item.id]?.status === 'failed')
  return {
    saved: items.value.filter(item => all[item.id]?.status === 'saved').length,
    skipped: items.value.filter(item => all[item.id]?.status === 'skipped').length,
    failed,
  }
})

function reasonOf(item: ChangeItem): string {
  const result = list.value?.results[item.id]
  return result?.status === 'failed'
    ? result.reason
    : ''
}

function describe(item: ChangeItem): string {
  switch (item.kind) {
    case 'create_account':
      return `New account ${item.name}`
    case 'rename_account':
      return `Rename ${item.from} to ${item.name}`
    case 'merge_accounts':
      return `Merge ${item.fromName} into ${item.intoName}`
    case 'create_record':
      return `${item.accountName}: new invoice ${item.fields.invoiceNo || shortDate(item.fields.invoiceDate)}`
    case 'update_record':
      return `${item.accountName}: edit invoice ${item.current.invoiceNo || shortDate(item.current.invoiceDate)}`
  }
}

const savedAccounts = computed(() => groups.value.filter(group => group.items.some(item => list.value?.results[item.id]?.status === 'saved')))

const subtitle = computed(() => {
  if (!list.value)
    return ''
  if (list.value.status === 'applied')
    return 'Saved'
  if (list.value.status === 'cancelled')
    return 'Cancelled'
  return `${plural(list.value.items.length, 'change')} · not saved yet`
})
</script>

<template>
  <div class="flex min-h-dvh flex-col bg-zinc-50 dark:bg-zinc-950">
    <AssistantHeader :title="list?.title || 'Change list'" :subtitle="subtitle" back="/assistant" back-label="Back to chat" class="sticky top-0 z-10" />

    <div v-if="loadError" class="m-auto max-w-xs p-4 text-center text-sm">
      {{ loadError }}
    </div>
    <div v-else-if="!list" class="m-auto" role="status">
      <AppSpinner class="size-5 text-zinc-400" />
      <span class="sr-only">Loading</span>
    </div>

    <!-- What became of a confirmed list -->
    <div v-else-if="list.status !== 'pending'" class="mx-auto flex w-full max-w-xl flex-col gap-5 p-4">
      <div v-if="list.status === 'cancelled'" class="py-8 text-center">
        <p class="text-base font-semibold">
          This change list was cancelled
        </p>
        <p class="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          None of its changes were saved.
        </p>
      </div>
      <template v-else>
        <div class="flex flex-col items-center gap-2 py-6 text-center">
          <IconCircleCheck class="size-10 text-emerald-600 dark:text-emerald-400" />
          <p class="text-lg font-semibold">
            Saved {{ plural(results.saved, 'change') }}
          </p>
          <p class="text-sm text-zinc-600 dark:text-zinc-400">
            <template v-if="results.skipped">
              Skipped {{ results.skipped }}
            </template>
            <template v-if="results.skipped && results.failed.length">
              ·
            </template>
            <template v-if="results.failed.length">
              {{ results.failed.length }} not saved
            </template>
          </p>
        </div>
        <section v-if="results.failed.length" class="flex flex-col gap-2">
          <h2 class="text-[13px] font-semibold text-zinc-600 dark:text-zinc-400">
            Not saved
          </h2>
          <div v-for="item in results.failed" :key="item.id" class="flex gap-2.5 rounded-xl border border-red-200 bg-white p-3 dark:border-red-500/30 dark:bg-zinc-900">
            <IconCircleX class="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
            <div class="min-w-0 text-sm">
              <p class="font-medium">
                {{ describe(item) }}
              </p>
              <p class="text-[13px] text-zinc-600 dark:text-zinc-400">
                {{ reasonOf(item) }}
              </p>
            </div>
          </div>
        </section>
        <section v-if="savedAccounts.length" class="flex flex-col gap-2">
          <h2 class="text-[13px] font-semibold text-zinc-600 dark:text-zinc-400">
            Open in the ledger
          </h2>
          <div class="flex flex-col divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            <RouterLink v-for="group in savedAccounts" :key="group.accountId" :to="accountPath({ id: group.accountId, book: group.book })" class="flex h-12 items-center justify-between gap-3 px-3.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
              <span class="min-w-0 truncate font-medium">{{ group.accountName }}</span>
              <span class="shrink-0 text-xs text-zinc-500">{{ BOOK_NAMES[group.book] }}</span>
            </RouterLink>
          </div>
        </section>
      </template>
      <RouterLink to="/assistant" class="btn btn-secondary h-12 rounded-xl text-[15px] font-semibold">
        Back to chat
      </RouterLink>
    </div>

    <!-- A list to review -->
    <template v-else>
      <div class="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5 p-4">
        <p v-if="unsure" class="flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-[13px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          <IconTriangleAlert class="size-4 shrink-0" />
          Not sure about {{ plural(unsure, 'value') }}, marked in yellow below. Correct anything that's wrong.
        </p>

        <section v-if="accountItems.length" class="flex flex-col gap-2">
          <h2 class="text-[13px] font-semibold text-zinc-600 dark:text-zinc-400">
            Accounts
          </h2>
          <label
            v-for="item in accountItems"
            :key="item.id"
            class="flex cursor-pointer gap-3 rounded-2xl border bg-white px-3.5 py-3 dark:bg-zinc-900"
            :class="item.kind === 'merge_accounts' ? 'border-orange-300 dark:border-orange-500/40' : 'border-zinc-200 dark:border-zinc-800'"
          >
            <input type="checkbox" class="mt-0.5 size-5.5 shrink-0 accent-indigo-600" :checked="kept.has(item.id)" @change="toggle(item)">
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="flex items-center gap-1.5">
                <span
                  class="rounded-full px-2 py-px text-xs font-semibold"
                  :class="{
                    'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300': item.kind === 'create_account',
                    'bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300': item.kind === 'rename_account',
                    'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300': item.kind === 'merge_accounts',
                  }"
                >{{ item.kind === 'create_account' ? 'New account' : item.kind === 'rename_account' ? 'Rename' : 'Merge' }}</span>
                <span class="text-xs text-zinc-500 dark:text-zinc-400">{{ BOOK_NAMES[item.book] }}</span>
              </span>
              <template v-if="item.kind === 'create_account'">
                <span class="text-[15px] font-semibold break-words">{{ item.name }}</span>
                <span class="text-[13px] text-zinc-600 dark:text-zinc-400">
                  {{ item.similar.length ? `Similar names: ${item.similar.join(', ')}` : 'No similar names' }}
                </span>
              </template>
              <template v-else-if="item.kind === 'rename_account'">
                <span class="break-words"><s class="text-zinc-500">{{ item.from }}</s> → <strong>{{ item.name }}</strong></span>
                <span class="text-[13px] text-zinc-600 dark:text-zinc-400">The old name is kept, so photos that use it are still matched to this account.</span>
              </template>
              <template v-else>
                <span class="break-words">{{ item.fromName }} <span class="text-zinc-500">· {{ plural(item.fromRecords, 'record') }}</span></span>
                <span class="flex items-center gap-1 text-[13px] text-zinc-600 dark:text-zinc-400"><IconArrowDown class="size-3.5" /> into</span>
                <span class="font-semibold break-words">{{ item.intoName }} <span class="font-normal text-zinc-500">· {{ plural(item.intoRecords, 'record') }}</span></span>
                <span class="mt-0.5 text-[13px] text-orange-800 dark:text-orange-300">
                  Keeps the name {{ item.name }}. A merge can't be undone in the app.
                </span>
              </template>
            </span>
          </label>
        </section>

        <section v-for="group in groups" :key="group.accountId" class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <h2 class="min-w-0 truncate text-[15px] font-semibold">
              {{ group.accountName }}
            </h2>
            <span class="shrink-0 rounded-full bg-zinc-100 px-2 py-px text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{{ BOOK_NAMES[group.book] }}</span>
          </div>
          <div class="flex flex-col divide-y divide-zinc-100 rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            <div v-for="item in group.items" :key="item.id" class="flex gap-3 px-3.5 py-3" :class="{ 'opacity-55': !kept.has(item.id) }">
              <input
                :id="`change-${item.id}`"
                type="checkbox"
                class="mt-0.5 size-5.5 shrink-0 accent-indigo-600"
                :checked="kept.has(item.id)"
                @change="toggle(item)"
              >
              <div class="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                <label :for="`change-${item.id}`" class="flex cursor-pointer items-center gap-1.5">
                  <span
                    class="rounded-full px-2 py-px text-xs font-semibold"
                    :class="item.kind === 'create_record'
                      ? 'bg-indigo-50 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-200'
                      : 'bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300'"
                  >{{ item.kind === 'create_record' ? 'New' : 'Edit' }}</span>
                  <span class="min-w-0 truncate font-semibold">
                    {{ item.kind === 'create_record'
                      ? (item.fields.invoiceNo ? `Invoice ${item.fields.invoiceNo}` : 'No invoice no.')
                      : (item.current.invoiceNo ? `Invoice ${item.current.invoiceNo}` : `Record of ${shortDate(item.current.invoiceDate)}`) }}
                  </span>
                </label>

                <!-- Each value shown; one the assistant was unsure of can be changed here. -->
                <template
                  v-for="key in (item.kind === 'create_record'
                    ? (['invoiceDate', 'invoiceAmount', 'chequeDate', 'chequeNo', 'chequeAmount', 'remark'] as RecordFieldKey[])
                    : changedKeys(item))"
                  :key="key"
                >
                  <div v-if="isUnsure(item, key)" class="flex flex-col gap-1 rounded-lg bg-amber-50 p-2 dark:bg-amber-500/10">
                    <span class="flex flex-wrap items-center gap-2">
                      <span class="text-[13px] text-zinc-600 dark:text-zinc-400">{{ FIELD_LABELS[key] }}</span>
                      <s v-if="item.kind === 'update_record'" class="text-[13px] text-zinc-500">{{ shown(key, item.current[key]) }}</s>
                      <MoneyInput
                        v-if="AMOUNTS.has(key)"
                        :model-value="amountOf(item, key)"
                        class="h-9 w-32 border-amber-300 font-semibold tabular dark:border-amber-500/50"
                        :aria-label="`${FIELD_LABELS[key]}, unsure`"
                        @update:model-value="setValue(item, key, $event)"
                      />
                      <DateInput
                        v-else-if="DATES.has(key)"
                        :model-value="dateOf(item, key)"
                        class="h-9 w-40 border-amber-300 dark:border-amber-500/50"
                        :aria-label="`${FIELD_LABELS[key]}, unsure`"
                        @update:model-value="setValue(item, key, $event)"
                      />
                      <input
                        v-else
                        :value="valueOf(item, key)"
                        class="input h-9 w-44 border-amber-300 dark:border-amber-500/50"
                        :aria-label="`${FIELD_LABELS[key]}, unsure`"
                        @input="setValue(item, key, ($event.target as HTMLInputElement).value)"
                      >
                    </span>
                    <span v-for="entry in item.unsure.filter(other => other.field === key)" :key="entry.question" class="text-[13px] text-amber-800 dark:text-amber-300">
                      {{ entry.question }}
                    </span>
                  </div>
                  <span v-else-if="item.kind === 'update_record'">
                    {{ FIELD_LABELS[key] }} <s class="text-zinc-500">{{ shown(key, item.current[key]) }}</s> → <strong>{{ shown(key, valueOf(item, key)) }}</strong>
                  </span>
                  <!-- The date and amount share a line, unless one of them is being checked above. -->
                  <span v-else-if="key === 'invoiceDate'">
                    {{ item.fields.invoiceDate ? shortDate(item.fields.invoiceDate) : 'No date' }}<template v-if="!isUnsure(item, 'invoiceAmount')">
                      · RM {{ formatCents(item.fields.invoiceAmount) }}
                    </template>
                  </span>
                  <span v-else-if="key === 'invoiceAmount' && isUnsure(item, 'invoiceDate')">
                    RM {{ formatCents(item.fields.invoiceAmount) }}
                  </span>
                  <span v-else-if="key === 'chequeDate'" class="text-[13px] text-zinc-600 dark:text-zinc-400">
                    {{ paymentLine(item) }}
                  </span>
                  <span v-else-if="key === 'remark' && item.fields.remark" class="text-[13px] text-zinc-600 dark:text-zinc-400">
                    Remark: {{ item.fields.remark }}
                  </span>
                </template>

                <span v-if="item.note" class="text-[13px] text-zinc-600 dark:text-zinc-400">{{ item.note }}</span>
                <span v-if="item.source" class="text-xs text-zinc-500">{{ item.source }}</span>
              </div>
            </div>
          </div>
        </section>

        <section v-if="list.assumptions.length" class="flex flex-col gap-1 rounded-2xl bg-zinc-100 px-3.5 py-3 text-[13px] text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
          <h2 class="flex items-center gap-1.5 font-semibold">
            <IconBookmark class="size-3.5" /> Assumed from memory
          </h2>
          <p v-for="line in list.assumptions" :key="line">
            {{ line }}
          </p>
        </section>
      </div>

      <div class="sticky bottom-0 border-t border-zinc-200 bg-white px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-zinc-800 dark:bg-zinc-900">
        <div class="mx-auto flex max-w-xl gap-2.5">
          <button type="button" class="btn btn-secondary h-12 flex-1 rounded-xl text-[15px] font-semibold" :disabled="saving || cancelling" @click="cancelList">
            <AppSpinner v-if="cancelling" class="size-4" />
            {{ cancelling ? 'Cancelling…' : 'Cancel' }}
          </button>
          <button type="button" class="btn h-12 flex-2 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500" :disabled="saving || cancelling || kept.size === 0" @click="confirmList">
            <AppSpinner v-if="saving" class="size-4" />
            {{ saving ? 'Saving…' : kept.size === 0 ? 'Nothing to save' : `Confirm ${plural(kept.size, 'change')}` }}
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
