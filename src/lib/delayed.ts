import type { Ref } from 'vue'
import { onScopeDispose, ref, watch } from 'vue'

/**
 * Follows `source`, but turns on only once it has been on for `delay` ms, and
 * then stays on for at least `minimum` ms. A wait that ends quickly shows
 * nothing, and one that does show does not blink.
 */
export function useDelayedFlag(source: () => boolean, { delay = 150, minimum = 500 } = {}): Readonly<Ref<boolean>> {
  const shown = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let shownAt = 0
  watch(source, (on) => {
    clearTimeout(timer)
    if (on && !shown.value) {
      timer = setTimeout(() => {
        shown.value = true
        shownAt = Date.now()
      }, delay)
    }
    else if (!on && shown.value) {
      timer = setTimeout(() => {
        shown.value = false
      }, Math.max(0, shownAt + minimum - Date.now()))
    }
  }, { immediate: true })
  onScopeDispose(() => clearTimeout(timer))
  return shown
}
