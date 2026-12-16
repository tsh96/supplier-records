<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'

withDefaults(defineProps<{
  title: string
  description?: string
  size?: 'sm' | 'md' | 'lg'
}>(), { size: 'md' })

const open = defineModel<boolean>('open', { required: true })
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const heading = useTemplateRef<HTMLHeadingElement>('heading')

function sync(value: boolean): void {
  const element = dialog.value
  if (!element)
    return
  if (value && !element.open) {
    element.showModal()
    // Without an explicit autofocus the browser focuses the first field, which on a phone opens a picker on every tap.
    if (!element.querySelector('[autofocus]'))
      heading.value?.focus()
  }
  else if (!value && element.open) {
    element.close()
  }
}

watch(open, sync, { flush: 'post' })
onMounted(() => sync(open.value))

function onBackdrop(event: MouseEvent): void {
  if (event.target === dialog.value)
    open.value = false
}
</script>

<template>
  <dialog
    ref="dialog"
    class="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-visible rounded-2xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-2xl outline-none max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
    :class="{ 'max-w-sm': size === 'sm', 'max-w-md': size === 'md', 'max-w-2xl': size === 'lg' }"
    @close="open = false"
    @click="onBackdrop"
  >
    <div class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
      <div class="px-5 pt-5 pb-4 sm:px-6">
        <h2 ref="heading" tabindex="-1" class="text-base font-semibold tracking-tight outline-none">
          {{ title }}
        </h2>
        <p v-if="description" class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {{ description }}
        </p>
        <div v-if="$slots.default" class="mt-4">
          <slot />
        </div>
      </div>
      <div
        v-if="$slots.footer"
        class="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 rounded-b-2xl border-t border-zinc-100 bg-zinc-50/90 px-5 py-3 backdrop-blur max-sm:rounded-none max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 dark:border-zinc-800 dark:bg-zinc-900/90"
      >
        <slot name="footer" />
      </div>
    </div>
  </dialog>
</template>
