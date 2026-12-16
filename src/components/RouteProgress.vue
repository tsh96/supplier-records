<script setup lang="ts">
// A thin bar along the top while a page's code is still downloading, the
// first time it is opened on a slow connection.
import { onScopeDispose, ref } from 'vue'
import { useRouter } from 'vue-router'

const router = useRouter()
const active = ref(true)
void router.isReady().finally(() => {
  active.value = false
})
const stops = [
  router.beforeEach(() => {
    active.value = true
  }),
  router.afterEach(() => {
    active.value = false
  }),
  router.onError(() => {
    active.value = false
  }),
]
onScopeDispose(() => stops.forEach(stop => stop()))
</script>

<template>
  <div v-if="active" class="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 animate-appear overflow-hidden" role="progressbar" aria-label="Opening page">
    <div class="h-full w-2/5 animate-indeterminate bg-indigo-500 motion-reduce:w-full motion-reduce:animate-none" />
  </div>
</template>
