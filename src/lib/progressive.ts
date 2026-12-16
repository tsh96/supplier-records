import type { ComponentPublicInstance, Ref, WatchSource } from 'vue'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

export interface Progressive {
  /** How many items to render. */
  limit: Ref<number>
  /** A function ref for an element after the rendered items, `:ref="sentinel"`; nearing it renders more. */
  sentinel: (element: Element | ComponentPublicInstance | null) => void
  more: () => void
}

/**
 * Renders long lists in steps: `limit` grows whenever `sentinel` comes within
 * a screen of the viewport, and starts over when `reset` changes.
 */
export function useProgressive(options: { step?: number, reset?: WatchSource } = {}): Progressive {
  const step = options.step ?? 200
  const limit = ref(step)
  const target = ref<Element | null>(null)
  let observer: IntersectionObserver | null = null

  function more(): void {
    limit.value += step
  }

  watch(target, (element) => {
    observer?.disconnect()
    observer = null
    if (!element)
      return
    observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting))
        return
      more()
      // Observing again reports the new position, so this repeats while the
      // sentinel stays close, as it does on a tall screen.
      void nextTick(() => {
        if (observer && target.value === element) {
          observer.unobserve(element)
          observer.observe(element)
        }
      })
    }, { rootMargin: '100% 0px' })
    observer.observe(element)
  }, { flush: 'post' })

  if (options.reset)
    watch(options.reset, () => limit.value = step)

  onBeforeUnmount(() => observer?.disconnect())
  return {
    limit,
    sentinel: element => target.value = element instanceof Element
      ? element
      : null,
    more,
  }
}
