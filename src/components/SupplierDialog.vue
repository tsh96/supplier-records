<script setup lang="ts">
import type { Supplier } from '../../shared/types.ts'
import { computed, ref, watch } from 'vue'
import { createSupplier, findSupplierByName, renameSupplier } from '~/lib/store.ts'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{
  /** Rename this supplier; omit to create one. */
  supplier?: Supplier
}>()
const emit = defineEmits<{ saved: [supplier: Supplier] }>()
const open = defineModel<boolean>('open', { required: true })

const name = ref('')
const touched = ref(false)

watch(open, (value) => {
  if (value) {
    name.value = props.supplier?.name ?? ''
    touched.value = false
  }
})

const error = computed(() => {
  const trimmed = name.value.trim()
  if (!trimmed)
    return 'Enter a name.'
  if (findSupplierByName(trimmed, props.supplier?.id))
    return 'A supplier with this name already exists.'
  return ''
})

function save(): void {
  touched.value = true
  if (error.value)
    return
  if (props.supplier) {
    renameSupplier(props.supplier.id, name.value)
    emit('saved', props.supplier)
  }
  else {
    emit('saved', createSupplier(name.value))
  }
  open.value = false
}
</script>

<template>
  <BaseDialog v-model:open="open" size="sm" :title="supplier ? 'Rename supplier' : 'New supplier'">
    <form id="supplier-form" novalidate @submit.prevent="save">
      <label class="label" for="supplier-name">Name</label>
      <input
        id="supplier-name"
        v-model="name"
        class="input mt-1.5"
        maxlength="120"
        autocomplete="off"
        autofocus
        :aria-invalid="touched && !!error"
        aria-describedby="supplier-name-error"
      >
      <p v-if="touched && error" id="supplier-name-error" class="mt-1.5 text-xs text-red-600 dark:text-red-400">
        {{ error }}
      </p>
    </form>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="open = false">
        Cancel
      </button>
      <button type="submit" form="supplier-form" class="btn btn-primary">
        {{ supplier ? 'Save' : 'Create supplier' }}
      </button>
    </template>
  </BaseDialog>
</template>
