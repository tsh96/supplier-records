<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'
import IconCheck from '~icons/lucide/circle-check'
import IconAlert from '~icons/lucide/circle-exclamation-point'
import IconX from '~icons/lucide/x'
import { dismissToast, toasts } from '~/lib/toast.ts'
import SyncPill from './SyncPill.vue'

/** Show saving and offline states here, while the sidebar that has them is not on screen. */
defineProps<{ syncPill?: boolean }>()

const host = useTemplateRef<HTMLElement>('host')

/**
 * Puts the messages above everything on the page. An open dialog covers
 * whatever was there before it, so each new message comes to the front again.
 */
function raise(): void {
  const element = host.value
  // Older browsers have no popovers; there the messages show as part of the page.
  if (!element?.showPopover)
    return
  if (element.matches(':popover-open'))
    element.hidePopover()
  element.showPopover()
}

onMounted(raise)
watch(() => toasts.at(-1)?.id, (id) => {
  if (id !== undefined)
    raise()
}, { flush: 'post' })
</script>

<template>
  <div ref="host" popover="manual" class="pointer-events-none fixed inset-x-0 top-auto bottom-0 z-50 flex h-auto w-full flex-col items-center gap-2 overflow-visible bg-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))]" aria-live="polite">
    <TransitionGroup
      enter-from-class="translate-y-2 opacity-0"
      leave-to-class="opacity-0"
      enter-active-class="transition duration-200 ease-out"
      leave-active-class="transition duration-150 ease-in"
    >
      <div
        v-for="item in toasts"
        :key="item.id"
        class="pointer-events-auto flex max-w-md items-center gap-3 rounded-xl bg-zinc-900 py-2.5 pr-2 pl-4 text-sm text-white shadow-lg ring-1 ring-black/5 dark:bg-zinc-100 dark:text-zinc-900"
        :role="item.tone === 'error' ? 'alert' : 'status'"
      >
        <IconAlert v-if="item.tone === 'error'" class="size-4 shrink-0 text-red-400 dark:text-red-600" />
        <IconCheck v-else-if="item.tone === 'success'" class="size-4 shrink-0 text-emerald-400 dark:text-emerald-600" />
        <span class="min-w-0 flex-1">{{ item.message }}</span>
        <button
          v-if="item.action"
          type="button"
          class="btn btn-sm text-indigo-300 hover:bg-white/10 dark:text-indigo-600 dark:hover:bg-black/5"
          @click="item.action.run(); dismissToast(item.id)"
        >
          {{ item.action.label }}
        </button>
        <button type="button" class="btn btn-sm btn-icon text-zinc-400 hover:bg-white/10 dark:hover:bg-black/5" aria-label="Dismiss" @click="dismissToast(item.id)">
          <IconX class="size-4" />
        </button>
      </div>
    </TransitionGroup>
    <SyncPill v-if="syncPill" />
  </div>
</template>
