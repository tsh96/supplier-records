<script setup lang="ts">
import { computed } from 'vue'
import IconCloud from '~icons/lucide/cloud'
import IconCloudOff from '~icons/lucide/cloud-off'
import IconLoader from '~icons/lucide/loader-circle'
import { session, sync } from '~/lib/store.ts'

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
      icon: IconLoader,
      text: 'Saving…',
      tone: '',
      spin: true,
      title: '',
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
    <component :is="view.icon" class="size-3.5" :class="{ 'animate-spin': view.spin }" />
    {{ view.text }}
  </span>
</template>
