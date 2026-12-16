<script setup lang="ts">
import { computed } from 'vue'
import IconCloud from '~icons/lucide/cloud'
import IconCloudOff from '~icons/lucide/cloud-off'
import { useDelayedFlag } from '~/lib/delayed.ts'
import { session, sync } from '~/lib/store.ts'
import AppSpinner from './AppSpinner.vue'

// A check for changes made elsewhere usually takes a moment; it shows only when it takes longer.
const syncing = useDelayedFlag(() => session.syncing, { delay: 400 })

const view = computed(() => {
  if (sync.state === 'retrying') {
    return {
      icon: IconCloudOff,
      text: `Offline · ${sync.pending} unsaved`,
      tone: 'text-amber-600 dark:text-amber-400',
      title: sync.error,
    }
  }
  if (sync.pending > 0) {
    return {
      icon: AppSpinner,
      text: 'Saving…',
      tone: '',
      title: `${sync.pending} ${sync.pending === 1
        ? 'change'
        : 'changes'} on the way to the server`,
    }
  }
  if (session.offline) {
    return {
      icon: IconCloudOff,
      text: 'Offline',
      tone: 'text-amber-600 dark:text-amber-400',
      title: 'Showing the last data loaded on this device.',
    }
  }
  if (syncing.value) {
    return {
      icon: AppSpinner,
      text: 'Syncing…',
      tone: '',
      title: 'Checking for changes made on other devices',
    }
  }
  const time = session.lastSyncedAt
    ? new Date(session.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : ''
  return {
    icon: IconCloud,
    text: 'Saved',
    tone: '',
    title: time
      ? `Synced at ${time}`
      : '',
  }
})
</script>

<template>
  <span class="inline-flex items-center gap-1.5" :class="view.tone" :title="view.title" role="status">
    <component :is="view.icon" class="size-3.5" />
    {{ view.text }}
  </span>
</template>
