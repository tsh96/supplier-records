<script setup lang="ts">
// Shows that a page is opening while its code is still downloading, the first
// time it is opened on a slow connection: a bar along the top, and a label
// once it takes long enough to look as if nothing happened.
import { onScopeDispose, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useDelayedFlag } from '~/lib/delayed.ts'
import { session } from '~/lib/store.ts'
import AppSpinner from './AppSpinner.vue'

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

// Before the records are in, the screen says it is loading by itself.
const labelled = useDelayedFlag(() => active.value && session.ready, { delay: 300, minimum: 300 })
</script>

<template>
  <div v-if="active" class="pointer-events-none fixed inset-x-0 top-0 z-50 h-1 animate-appear overflow-hidden" role="progressbar" aria-label="Opening page">
    <div class="h-full w-2/5 animate-indeterminate bg-indigo-500 motion-reduce:w-full motion-reduce:animate-none" />
  </div>
  <Transition
    enter-from-class="-translate-y-2 opacity-0"
    leave-to-class="opacity-0"
    enter-active-class="transition duration-200 ease-out"
    leave-active-class="transition duration-150 ease-in"
  >
    <div v-if="labelled" class="pointer-events-none fixed inset-x-0 top-[max(1rem,env(safe-area-inset-top))] z-50 flex justify-center px-4">
      <p class="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-zinc-700 shadow-lg ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-200 dark:ring-zinc-700" role="status">
        <AppSpinner class="size-4" /> Opening page…
      </p>
    </div>
  </Transition>
</template>
