<script setup lang="ts">
// Where the sidebar is hidden (a ledger on a phone), saving and offline
// states show in a small pill at the bottom of the screen instead.
import { useDelayedFlag } from '~/lib/delayed.ts'
import { session, sync } from '~/lib/store.ts'
import SyncIndicator from './SyncIndicator.vue'

const saving = useDelayedFlag(() => sync.pending > 0, { minimum: 800 })
</script>

<template>
  <Transition
    enter-from-class="translate-y-2 opacity-0"
    leave-to-class="opacity-0"
    enter-active-class="transition duration-200 ease-out"
    leave-active-class="transition duration-150 ease-in"
  >
    <div
      v-if="saving || sync.state === 'retrying' || session.offline"
      class="pointer-events-auto rounded-full bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 shadow-lg ring-1 ring-zinc-200 md:hidden dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-700"
    >
      <SyncIndicator />
    </div>
  </Transition>
</template>
