<script setup lang="ts">
import type { Book } from '../../shared/books.ts'
import type { Account } from '../../shared/types.ts'
import { computed, ref, watch } from 'vue'
import { createAccount, findAccountByName, renameAccount } from '~/lib/store.ts'
import { BOOK_INFO } from '../../shared/books.ts'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{
  /** The book a new account goes into. */
  book: Book
  /** Rename this account; omit to create one. */
  account?: Account
}>()
const emit = defineEmits<{ saved: [account: Account] }>()
const open = defineModel<boolean>('open', { required: true })

const name = ref('')
const touched = ref(false)
const one = computed(() => BOOK_INFO[props.account?.book ?? props.book].one)

watch(open, (value) => {
  if (value) {
    name.value = props.account?.name ?? ''
    touched.value = false
  }
})

const error = computed(() => {
  const trimmed = name.value.trim()
  if (!trimmed)
    return 'Enter a name.'
  if (findAccountByName(props.account?.book ?? props.book, trimmed, props.account?.id))
    return `A ${one.value} with this name already exists.`
  return ''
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
    <form id="account-form" novalidate @submit.prevent="save">
      <label class="label" for="account-name">Name</label>
      <input
        id="account-name"
        v-model="name"
        class="input mt-1.5"
        maxlength="120"
        autocomplete="off"
        autofocus
        :aria-invalid="touched && !!error"
        aria-describedby="account-name-error"
      >
      <p v-if="touched && error" id="account-name-error" class="mt-1.5 text-xs text-red-600 dark:text-red-400">
        {{ error }}
      </p>
    </form>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="open = false">
        Cancel
      </button>
      <button type="submit" form="account-form" class="btn btn-primary">
        {{ account ? 'Save' : `Create ${one}` }}
      </button>
    </template>
  </BaseDialog>
</template>
