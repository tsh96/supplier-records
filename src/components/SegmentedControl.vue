<script setup lang="ts" generic="T extends string">
defineProps<{
  options: readonly { value: T, label: string }[]
  label: string
}>()

const model = defineModel<T>({ required: true })
</script>

<template>
  <div role="radiogroup" :aria-label="label" class="inline-flex shrink-0 rounded-lg bg-zinc-200/60 p-0.5 dark:bg-zinc-800">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="model === option.value"
      class="h-8 cursor-pointer rounded-md px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-indigo-500"
      :class="model === option.value
        ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-600 dark:text-white'
        : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'"
      @click="model = option.value"
    >
      {{ option.label }}
    </button>
  </div>
</template>
