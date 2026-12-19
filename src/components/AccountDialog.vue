<script setup lang="ts">
import type { Book } from '../../shared/books.ts'
import type { Account } from '../../shared/types.ts'
import { computed, ref, useId, watch } from 'vue'
import { accountPath } from '~/lib/books.ts'
import { accountsByName, createAccount, findAccountByName, renameAccount } from '~/lib/store.ts'
import { BOOK_INFO } from '../../shared/books.ts'
import { similarNames } from '../../shared/names.ts'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{
  /** The book a new account goes into. */
  book: Book
  /** Rename this account; omit to create one. */
  account?: Account
}>()
const emit = defineEmits<{ saved: [account: Account] }>()
const open = defineModel<boolean>('open', { required: true })

// The page can hold a rename dialog and a new-account dialog at once, so ids are their own.
const uid = useId()
const name = ref('')
const touched = ref(false)
const book = computed(() => props.account?.book ?? props.book)
const one = computed(() => BOOK_INFO[book.value].one)

watch(open, (value) => {
  if (value) {
    name.value = props.account?.name ?? ''
    touched.value = false
  }
})

const duplicate = computed(() => findAccountByName(book.value, name.value, props.account?.id))

const error = computed(() => {
  if (!name.value.trim())
    return 'Enter a name.'
  if (duplicate.value)
    return `A ${one.value} named “${duplicate.value.name}” already exists.`
  return ''
})
/** A name already taken shows at once; an empty one only on saving. */
const showError = computed(() => !!error.value && (touched.value || !!duplicate.value))

/** Names that may be the same business, typed another way. */
const similar = computed(() => {
  const typed = name.value.trim()
  if (!typed || error.value)
    return []
  const others = accountsByName.value[book.value].filter(a => a.id !== props.account?.id)
  return similarNames(typed, others, 3)
})

function save(): void {
  touched.value = true
  if (error.value)
    return
  if (props.account) {
    renameAccount(props.account.id, name.value)
    emit('saved', props.account)
  }
  else {
    emit('saved', createAccount(props.book, name.value))
  }
  open.value = false
}
</script>

<template>
  <BaseDialog v-model:open="open" size="sm" :title="account ? `Rename ${one}` : `New ${one}`">
    <form :id="`${uid}-form`" novalidate @submit.prevent="save">
      <label class="label" :for="`${uid}-name`">Name</label>
      <input
        :id="`${uid}-name`"
        v-model="name"
        class="input mt-1.5"
        maxlength="120"
        autocomplete="off"
        autofocus
        :aria-invalid="showError"
        :aria-describedby="`${uid}-error ${uid}-similar`"
      >
      <p v-if="showError" :id="`${uid}-error`" class="mt-1.5 text-xs text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <div v-else-if="similar.length" :id="`${uid}-similar`" class="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
        <p>Already here, with a similar name:</p>
        <ul class="mt-1 space-y-0.5">
          <li v-for="other in similar" :key="other.id">
            <RouterLink :to="accountPath(other)" class="font-medium break-words underline-offset-2 hover:underline" @click="open = false">
              {{ other.name }}
            </RouterLink>
          </li>
        </ul>
      </div>
    </form>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="open = false">
        Cancel
      </button>
      <button type="submit" :form="`${uid}-form`" class="btn btn-primary">
        {{ account ? 'Save' : `Create ${one}` }}
      </button>
    </template>
  </BaseDialog>
</template>
