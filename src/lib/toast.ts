import { reactive } from 'vue'

export interface Toast {
  id: number
  message: string
  tone: 'default' | 'success' | 'error'
  action?: { label: string, run: () => void }
}

export const toasts = reactive<Toast[]>([])
let nextId = 1

/** Shows a message for a while, and returns its id so it can be dismissed sooner. */
export function toast(message: string, options: Partial<Omit<Toast, 'id' | 'message'>> & { duration?: number } = {}): number {
  const id = nextId++
  const { duration = options.action ? 6000 : 3500, ...rest } = options
  toasts.push({
    id,
    message,
    tone: 'default',
    ...rest,
  })
  if (toasts.length > 3)
    toasts.shift()
  setTimeout(dismissToast, duration, id)
  return id
}

export function dismissToast(id: number): void {
  const index = toasts.findIndex(t => t.id === id)
  if (index !== -1)
    toasts.splice(index, 1)
}
