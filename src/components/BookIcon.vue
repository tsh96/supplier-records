<script setup lang="ts">
import type { Book } from '../../shared/books.ts'
import IconLandmark from '~icons/lucide/landmark'
import IconStore from '~icons/lucide/store'
import IconUsers from '~icons/lucide/users'

defineProps<{ book: Book }>()

const icons = {
  supplier: IconStore,
  customer: IconUsers,
  government: IconLandmark,
}
</script>

<template>
  <component :is="icons[book]" aria-hidden="true" />
</template>
