<script setup lang="ts">
import type { LedgerRecord, RecordFields } from '../../shared/types.ts'
import { reactive, watch } from 'vue'
import IconTrash from '~icons/lucide/trash'
import { today } from '../../shared/dates.ts'
import { emptyRecordFields, RECORD_FIELD_KEYS } from '../../shared/types.ts'
import BaseDialog from './BaseDialog.vue'
import DateInput from './DateInput.vue'
import MoneyInput from './MoneyInput.vue'

const props = defineProps<{
  /** The record to edit; null to add a new one. */
  record: LedgerRecord | null
}>()
const emit = defineEmits<{
  save: [fields: RecordFields]
  delete: [id: string]
}>()
const open = defineModel<boolean>('open', { required: true })

const draft = reactive<RecordFields>(emptyRecordFields())

watch(open, (value) => {
  if (!value)
    return
  const source = props.record ?? {
    ...emptyRecordFields(),
    invoiceDate: today(),
  }
  for (const key of RECORD_FIELD_KEYS)
    Object.assign(draft, { [key]: source[key] })
})

function save(): void {
  emit('save', {
    ...draft,
    invoiceNo: draft.invoiceNo.trim(),
    chequeNo: draft.chequeNo.trim(),
  })
  open.value = false
}

function remove(): void {
  if (props.record)
    emit('delete', props.record.id)
  open.value = false
}
</script>

<template>
  <BaseDialog v-model:open="open" :title="record ? 'Edit record' : 'New record'">
    <form id="record-form" class="space-y-5" @submit.prevent="save">
      <fieldset class="grid gap-3 sm:grid-cols-2">
        <legend class="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">
          Invoice
        </legend>
        <label class="block">
          <span class="label">Date</span>
          <DateInput v-model="draft.invoiceDate" class="mt-1.5" />
        </label>
        <label class="block">
          <span class="label">Invoice no.</span>
          <input v-model="draft.invoiceNo" class="input mt-1.5" maxlength="200" autocomplete="off">
        </label>
        <label class="block sm:col-span-2">
          <span class="label">Amount</span>
          <MoneyInput v-model="draft.invoiceAmount" class="mt-1.5" />
        </label>
      </fieldset>

      <fieldset class="grid gap-3 sm:grid-cols-2">
        <legend class="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">
          Payment
        </legend>
        <label class="block">
          <span class="label">Cheque date</span>
          <DateInput v-model="draft.chequeDate" class="mt-1.5" />
        </label>
        <label class="block">
          <span class="label">Cheque no.</span>
          <input v-model="draft.chequeNo" class="input mt-1.5" maxlength="200" autocomplete="off">
        </label>
        <div class="sm:col-span-2">
          <div class="flex items-center justify-between">
            <label class="label" for="record-cheque-amount">Amount</label>
            <button
              v-if="draft.invoiceAmount !== 0 && draft.chequeAmount !== draft.invoiceAmount"
              type="button"
              class="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              @click="draft.chequeAmount = draft.invoiceAmount"
            >
              Same as invoice
            </button>
          </div>
          <MoneyInput id="record-cheque-amount" v-model="draft.chequeAmount" class="mt-1.5" />
        </div>
      </fieldset>

      <label class="block">
        <span class="label">Remark</span>
        <textarea v-model="draft.remark" rows="2" maxlength="4000" class="input mt-1.5 h-auto py-2" />
      </label>
    </form>

    <template #footer>
      <button v-if="record" type="button" class="btn btn-ghost mr-auto text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/50" @click="remove">
        <IconTrash class="size-4" /> Delete
      </button>
      <button type="button" class="btn btn-secondary" @click="open = false">
        Cancel
      </button>
      <button type="submit" form="record-form" class="btn btn-primary">
        {{ record ? 'Save' : 'Add record' }}
      </button>
    </template>
  </BaseDialog>
</template>
