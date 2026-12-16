<script setup lang="ts">
const props = withDefaults(defineProps<{ variant?: 'cell' | 'field' }>(), { variant: 'field' })
/** `YYYY-MM-DD`, or null for no date. */
const model = defineModel<string | null>({ required: true })

function commit(event: Event): void {
  const input = event.target as HTMLInputElement
  // While a year is half typed the value is out of range; wait for a real date.
  if (!input.validity.valid)
    return
  model.value = input.value || null
}

function onBlur(event: Event): void {
  const input = event.target as HTMLInputElement
  if (!input.validity.valid)
    input.value = model.value ?? ''
}
</script>

<template>
  <input
    type="date"
    :value="model ?? ''"
    min="1900-01-01"
    max="2999-12-31"
    class="tabular"
    :class="props.variant === 'cell' ? 'cell' : 'input'"
    :data-empty="!model || undefined"
    @change="commit"
    @blur="onBlur"
  >
</template>
