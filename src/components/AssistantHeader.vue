<script setup lang="ts">
import IconChevronLeft from '~icons/lucide/chevron-left'

defineProps<{
  title: string
  subtitle?: string
  /** Where the back button leads. */
  back: string
  backLabel: string
  /** Hide the back button where the sidebar is beside the page. */
  backOnPhonesOnly?: boolean
}>()
</script>

<template>
  <header class="flex h-14 shrink-0 items-center gap-1 border-b border-zinc-200 bg-white px-2 pt-[env(safe-area-inset-top)] box-content dark:border-zinc-800 dark:bg-zinc-900">
    <RouterLink :to="back" class="btn btn-ghost size-11 rounded-xl px-0" :class="{ 'md:hidden': backOnPhonesOnly }" :aria-label="backLabel">
      <IconChevronLeft class="size-5.5" />
    </RouterLink>
    <div class="flex min-w-0 flex-1 flex-col px-1" :class="{ 'md:pl-3': backOnPhonesOnly }">
      <h1 class="truncate text-base leading-tight font-semibold">
        {{ title }}
      </h1>
      <p v-if="subtitle" class="truncate text-xs text-zinc-500 dark:text-zinc-400">
        {{ subtitle }}
      </p>
    </div>
    <slot />
  </header>
</template>
