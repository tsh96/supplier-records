<script setup lang="ts">
import type { TranscriptItem } from '../../shared/agent.ts'
import { onMounted, ref, useTemplateRef } from 'vue'
import IconCheck from '~icons/lucide/check'

type Ask = Extract<TranscriptItem, { kind: 'ask' }>

const props = defineProps<{ ask: Ask, busy: boolean }>()
const emit = defineEmits<{
  answer: [choices: string[]]
  /** The user wants to type an answer of their own. */
  other: []
  close: []
}>()

const picked = ref<string[]>([])
const sheet = useTemplateRef<HTMLElement>('sheet')

function choose(label: string): void {
  if (!props.ask.multiSelect) {
    emit('answer', [label])
    return
  }
  picked.value = picked.value.includes(label)
    ? picked.value.filter(other => other !== label)
    : [...picked.value, label]
}

onMounted(() => sheet.value?.querySelector<HTMLElement>('button')?.focus())
</script>

<template>
  <div class="fixed inset-0 z-40 bg-zinc-950/45 motion-safe:animate-fade-in" aria-hidden="true" @click="emit('close')" />
  <div
    ref="sheet"
    role="dialog"
    aria-modal="true"
    aria-labelledby="ask-question"
    class="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[85dvh] max-w-xl flex-col gap-3 overflow-y-auto rounded-t-2xl bg-white px-4 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl dark:bg-zinc-900"
    @keydown.esc="emit('close')"
  >
    <div class="mx-auto h-1 w-10 shrink-0 rounded-full bg-zinc-300 dark:bg-zinc-700" aria-hidden="true" />
    <div class="flex flex-col gap-1.5">
      <p class="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
        {{ ask.multiSelect ? 'Pick one or more' : 'Pick one' }}
      </p>
      <h2 id="ask-question" class="text-lg leading-snug font-semibold">
        {{ ask.question }}
      </h2>
      <p v-if="ask.context" class="text-[13px] whitespace-pre-line text-zinc-600 dark:text-zinc-400">
        {{ ask.context }}
      </p>
    </div>
    <div class="flex flex-col gap-2">
      <button
        v-for="option in ask.options"
        :key="option.label"
        type="button"
        class="flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-50 dark:hover:bg-zinc-800"
        :class="picked.includes(option.label)
          ? 'border-indigo-400 bg-indigo-50/60 dark:border-indigo-500 dark:bg-indigo-500/10'
          : 'border-zinc-200 dark:border-zinc-700'"
        :aria-pressed="ask.multiSelect ? picked.includes(option.label) : undefined"
        :disabled="busy"
        @click="choose(option.label)"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-[15px] font-semibold">{{ option.label }}</span>
          <span v-if="option.description" class="text-[13px] text-zinc-600 dark:text-zinc-400">{{ option.description }}</span>
        </span>
        <IconCheck v-if="picked.includes(option.label)" class="mt-0.5 size-5 text-indigo-600 dark:text-indigo-400" />
      </button>
      <button
        type="button"
        class="flex flex-col gap-0.5 rounded-xl border border-zinc-200 px-3.5 py-3 text-left transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:border-zinc-700 dark:hover:bg-zinc-800"
        :disabled="busy"
        @click="emit('other')"
      >
        <span class="text-[15px] font-semibold">Other…</span>
        <span class="text-[13px] text-zinc-600 dark:text-zinc-400">Type your own answer</span>
      </button>
    </div>
    <button
      v-if="ask.multiSelect"
      type="button"
      class="btn h-12 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500"
      :disabled="busy || picked.length === 0"
      @click="emit('answer', picked)"
    >
      {{ picked.length ? `Confirm (${picked.length})` : 'Pick one first' }}
    </button>
    <button type="button" class="btn btn-ghost h-11" @click="emit('close')">
      Answer later
    </button>
  </div>
</template>
