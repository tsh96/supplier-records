<script setup lang="ts">
import { computed } from 'vue'
import { confirmState, settleConfirm } from '~/lib/confirm.ts'
import BaseDialog from './BaseDialog.vue'

const open = computed({
  get: () => confirmState.open,
  set: (value) => {
    if (!value)
      settleConfirm(false)
  },
})
</script>

<template>
  <BaseDialog v-model:open="open" size="sm" :title="confirmState.options.title" :description="confirmState.options.message">
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="settleConfirm(false)">
        {{ confirmState.options.cancelLabel ?? 'Cancel' }}
      </button>
      <button
        type="button"
        class="btn"
        :class="confirmState.options.danger ? 'btn-danger' : 'btn-primary'"
        autofocus
        @click="settleConfirm(true)"
      >
        {{ confirmState.options.confirmLabel ?? 'Confirm' }}
      </button>
    </template>
  </BaseDialog>
</template>
