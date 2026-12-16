<script setup lang="ts">
import IconArrowLeft from '~icons/lucide/arrow-left'

defineProps<{
  title: string
  subtitle?: string
}>()
</script>

<template>
  <header class="flex flex-wrap items-center gap-x-3 gap-y-3">
    <RouterLink to="/" class="btn btn-ghost btn-icon -ml-2 md:hidden" aria-label="Back to suppliers">
      <IconArrowLeft class="size-5" />
    </RouterLink>
    <div class="min-w-0 flex-1">
      <h1 class="line-clamp-2 text-xl font-semibold tracking-tight break-words sm:text-2xl">
        {{ title }}
      </h1>
      <p v-if="subtitle" class="mt-0.5 truncate text-sm text-zinc-500 dark:text-zinc-400">
        {{ subtitle }}
      </p>
    </div>
    <div v-if="$slots.actions" class="flex items-center gap-1.5">
      <slot name="actions" />
    </div>
  </header>
</template>
