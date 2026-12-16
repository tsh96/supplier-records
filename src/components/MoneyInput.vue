<script setup lang="ts">
import { ref, watch } from 'vue'
import { money } from '~/lib/format.ts'
import { parseMoney } from '../../shared/money.ts'

const props = withDefaults(defineProps<{ variant?: 'cell' | 'field' }>(), { variant: 'field' })
/** Integer cents. */
const model = defineModel<number>({ required: true })

const text = ref(money(model.value))
const focused = ref(false)
const invalid = ref(false)

// Outside changes (another device, undo) show up unless the field is being edited.
watch(model, (value) => {
  if (!focused.value)
    text.value = money(value)
})

function onInput(event: Event): void {
  text.value = (event.target as HTMLInputElement).value
  const cents = parseMoney(text.value)
  invalid.value = cents === null
  if (cents !== null)
    model.value = cents
}

function onBlur(): void {
  focused.value = false
  invalid.value = false
  text.value = money(model.value)
}
</script>

<template>
  <input
    :value="text"
    type="text"
    inputmode="decimal"
    autocomplete="off"
    spellcheck="false"
    placeholder="0.00"
    class="text-right tabular"
    :class="props.variant === 'cell' ? 'cell' : 'input'"
    :aria-invalid="invalid"
    @focus="focused = true"
    @input="onInput"
    @blur="onBlur"
  >
</template>
