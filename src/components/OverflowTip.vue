<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'

/**
 * Shows the full text of anything cut short with an ellipsis (`truncate` or
 * `line-clamp-*`) when the mouse rests on it or the keyboard moves to it.
 * Anywhere on a link or button counts, padding and counts included, so a
 * sidebar row shows its name wherever the pointer is on it. One set of
 * listeners on the document covers every page, so new cut-off text needs no
 * code of its own. Text that fits gets no tip, and text with its own `title`
 * keeps it. The full text is already in the page for screen readers, so the
 * tip is hidden from them.
 */
const CUT = '.truncate, [class*="line-clamp-"]'
const OPEN_DELAY = 350
/** Moving on to the next cut-off name right after a tip closed shows its tip at once. */
const WARM_FOR = 500
const GAP = 6
const MARGIN = 8

const tip = useTemplateRef('tip')
const open = ref(false)
const text = ref('')
let target: HTMLElement | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let closedAt = Number.NEGATIVE_INFINITY

function isCut(el: HTMLElement): boolean {
  if (!el.classList.contains('truncate'))
    return el.scrollHeight > el.clientHeight + 1
  // scrollWidth rounds to whole pixels, so a name a fraction of a pixel too wide,
  // which the browser still cuts to "…", would read as fitting. Measure the text itself.
  const range = document.createRange()
  range.selectNodeContents(el)
  const style = getComputedStyle(el)
  const box = el.getBoundingClientRect().width
    - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
    - Number.parseFloat(style.borderLeftWidth) - Number.parseFloat(style.borderRightWidth)
  return range.getBoundingClientRect().width > box + 0.01 || el.scrollWidth > el.clientWidth
}

function needsTip(el: HTMLElement): boolean {
  return !el.hasAttribute('title') && !el.querySelector('[title]') && isCut(el)
}

/** The cut-off text under the pointer, else the first in the link or button it is on. */
function cutAt(el: Element | null): HTMLElement | undefined {
  const own = el?.closest<HTMLElement>(CUT)
  if (own && needsTip(own))
    return own
  const row = el?.closest('a, button')
  return row
    ? [
        ...row.querySelectorAll<HTMLElement>(CUT),
      ].find(needsTip)
    : undefined
}

async function show(el: HTMLElement): Promise<void> {
  text.value = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (!text.value)
    return
  open.value = true
  await nextTick()
  const box = tip.value
  if (!box || el !== target)
    return
  // Measure at the top left, where the tip has the whole width to wrap in, then move it.
  box.style.left = '0px'
  box.style.top = '0px'
  const r = el.getBoundingClientRect()
  const { offsetWidth: w, offsetHeight: h } = box
  // The tip's padding is 8px, so its text lines up with the text it completes.
  const left = Math.min(Math.max(r.left - 8, MARGIN), innerWidth - w - MARGIN)
  const below = r.bottom + GAP
  const top = below + h <= innerHeight - MARGIN
    ? below
    : Math.max(r.top - GAP - h, MARGIN)
  box.style.left = `${left}px`
  box.style.top = `${top}px`
}

function schedule(el: HTMLElement, delay: number): void {
  clearTimeout(timer)
  target = el
  timer = setTimeout(() => void show(el), delay)
}

function hide(): void {
  clearTimeout(timer)
  target = undefined
  if (open.value)
    closedAt = performance.now()
  open.value = false
}

function onPointerOver(event: PointerEvent): void {
  if (event.pointerType !== 'mouse')
    return
  const el = cutAt(event.target as Element)
  if (el === target)
    return
  if (!el)
    return hide()
  const warm = open.value || performance.now() - closedAt < WARM_FOR
  schedule(el, warm ? 0 : OPEN_DELAY)
}

function onPointerOut(event: PointerEvent): void {
  // Leaving the window.
  if (!event.relatedTarget)
    hide()
}

function onFocusIn(event: FocusEvent): void {
  const el = event.target as HTMLElement
  if (!el.matches?.(':focus-visible'))
    return
  const cut = cutAt(el)
  if (cut)
    schedule(cut, 0)
  else hide()
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape')
    hide()
}

const listeners: [EventTarget, string, EventListener][] = [
  [document, 'pointerover', onPointerOver as EventListener],
  [document, 'pointerout', onPointerOut as EventListener],
  [document, 'pointerdown', hide],
  [document, 'focusin', onFocusIn as EventListener],
  [document, 'focusout', hide],
  [document, 'keydown', onKeyDown as EventListener],
  [document, 'scroll', hide],
  [window, 'resize', hide],
  [window, 'blur', hide],
]

onMounted(() => {
  for (const [on, type, listener] of listeners)
    on.addEventListener(type, listener, { capture: true, passive: true })
})

onBeforeUnmount(() => {
  hide()
  for (const [on, type, listener] of listeners)
    on.removeEventListener(type, listener, { capture: true })
})
</script>

<template>
  <Transition
    enter-active-class="transition-opacity duration-100 ease-out"
    enter-from-class="opacity-0"
    leave-active-class="transition-opacity duration-75 ease-in"
    leave-to-class="opacity-0"
  >
    <div
      v-if="open"
      ref="tip"
      class="pointer-events-none fixed top-0 left-0 z-50 w-max max-w-[min(32rem,calc(100vw-1rem))] rounded-md bg-zinc-900 px-2 py-1 text-[13px] leading-5 font-normal break-words text-zinc-50 shadow-lg dark:bg-zinc-700 dark:ring-1 dark:ring-white/10"
      aria-hidden="true"
    >
      {{ text }}
    </div>
  </Transition>
</template>
