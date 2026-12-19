<script setup lang="ts">
import type { AccountSummary } from '../../shared/types.ts'
import { computed, ref, watch } from 'vue'
import { plural } from '~/lib/format.ts'
import { accountById, accountsByName, mergeNameTakenBy } from '~/lib/store.ts'
import { BOOK_INFO } from '../../shared/books.ts'
import { similarNames } from '../../shared/names.ts'
import AccountCombobox from './AccountCombobox.vue'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{
  /** The account on screen, merged with one picked here. */
  account: AccountSummary
}>()
const emit = defineEmits<{ merge: [otherId: string, name: string] }>()
const open = defineModel<boolean>('open', { required: true })

const info = computed(() => BOOK_INFO[props.account.book])
const otherId = ref<string | null>(null)
const other = computed(() => (otherId.value
  ? accountById.value.get(otherId.value)
  : undefined))
/** The account whose name the merged one keeps. */
const keepId = ref('')

watch(open, (value) => {
  if (value)
    otherId.value = null
})

const others = computed(() => accountsByName.value[props.account.book].filter(a => a.id !== props.account.id))
const similar = computed(() => similarNames(props.account.name, others.value, 6))

function choose(account: AccountSummary): void {
  otherId.value = account.id
  // The name of the one used more is usually the right one, when it is free to keep.
  const [more, fewer] = account.recordCount > props.account.recordCount
    ? [account, props.account]
    : [props.account, account]
  keepId.value = mergeNameTakenBy(props.account.id, account.id, more.name)
    ? fewer.id
    : more.id
}

const pair = computed(() => (other.value
  ? [props.account, other.value]
  : []))
const kept = computed(() => pair.value.find(a => a.id === keepId.value))
const dropped = computed(() => pair.value.find(a => a.id !== keepId.value))
const total = computed(() => pair.value.reduce((sum, a) => sum + a.recordCount, 0))
/** For each of the two names, the other account that already has it, when that stops the merged one taking it. */
const takenBy = computed(() => new Map(pair.value.map(a => [
  a.id,
  mergeNameTakenBy(pair.value[0]!.id, pair.value[1]!.id, a.name),
])))

function merge(): void {
  if (!other.value || !kept.value || takenBy.value.get(kept.value.id))
    return
  emit('merge', other.value.id, kept.value.name)
  open.value = false
}
</script>

<template>
  <BaseDialog
    v-model:open="open"
    :title="`Merge ${info.one}`"
    :description="`For two ${info.many} that are really one business, such as a misspelt or shortened name. Their records are put together under one name.`"
  >
    <template v-if="!other">
      <p class="text-sm">
        Merge <span class="font-medium">{{ account.name }}</span> with:
      </p>
      <div v-if="similar.length" class="mt-3">
        <p class="label">
          Similar names
        </p>
        <ul class="mt-1.5 flex flex-wrap gap-1.5">
          <li v-for="match in similar" :key="match.id" class="min-w-0">
            <button type="button" class="btn btn-secondary btn-sm max-w-full" @click="choose(match)">
              <span class="truncate">{{ match.name }}</span>
            </button>
          </li>
        </ul>
      </div>
      <p class="label mt-4">
        {{ similar.length ? `Or find another ${info.one}` : `Find the other ${info.one}` }}
      </p>
      <AccountCombobox
        class="mt-1.5"
        inline
        :book="account.book"
        :exclude="[account.id]"
        :placeholder="`Name of the other ${info.one}`"
        :label="`The ${info.one} to merge with`"
        @pick="choose"
      />
    </template>

    <template v-else>
      <fieldset>
        <legend class="label">
          Name to keep
        </legend>
        <div class="mt-1.5 space-y-2">
          <label
            v-for="option in pair"
            :key="option.id"
            class="flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors"
            :class="[
              option.id === keepId
                ? 'border-indigo-400 bg-indigo-50/60 dark:border-indigo-500/60 dark:bg-indigo-500/10'
                : 'border-zinc-200 dark:border-zinc-700',
              takenBy.get(option.id)
                ? 'cursor-not-allowed'
                : option.id === keepId ? 'cursor-pointer' : 'cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/50',
            ]"
          >
            <input
              v-model="keepId"
              type="radio"
              name="merge-keep"
              :value="option.id"
              :disabled="!!takenBy.get(option.id)"
              :aria-describedby="takenBy.get(option.id) ? `merge-taken-${option.id}` : undefined"
              class="mt-1 accent-indigo-600"
            >
            <span class="min-w-0">
              <span class="block font-medium break-words" :class="{ 'text-zinc-400 dark:text-zinc-500': takenBy.get(option.id) }">{{ option.name }}</span>
              <span class="block text-xs text-zinc-500 dark:text-zinc-400">
                {{ plural(option.recordCount, 'record') }}<template v-if="option.pendingCount"> · {{ option.pendingCount.toLocaleString() }} unpaid</template>
              </span>
              <span v-if="takenBy.get(option.id)" :id="`merge-taken-${option.id}`" class="mt-1 block text-xs text-amber-700 dark:text-amber-400">
                Can't keep this name: {{ takenBy.get(option.id)!.name }} has it too. Merge that {{ info.one }} first, or rename it.
              </span>
            </span>
          </label>
        </div>
      </fieldset>
      <p class="mt-4 text-sm text-zinc-600 dark:text-zinc-300">
        All {{ plural(total, 'record') }} will be under <span class="font-medium">{{ kept?.name }}</span>,
        and <span class="font-medium">{{ dropped?.name }}</span> will no longer be listed.
        This cannot be undone here; download a backup first if you may need to tell them apart again.
      </p>
      <button type="button" class="mt-3 text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400" @click="otherId = null">
        Choose another {{ info.one }}
      </button>
    </template>

    <template #footer>
      <button type="button" class="btn btn-secondary" @click="open = false">
        Cancel
      </button>
      <button type="button" class="btn btn-primary" :disabled="!other || !!takenBy.get(keepId)" @click="merge">
        Merge {{ info.many }}
      </button>
    </template>
  </BaseDialog>
</template>
