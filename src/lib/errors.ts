// The last resort for errors nothing else handled: without it, a button whose
// code fails looks as if it did nothing.

import type { App } from 'vue'
import { ApiError } from './api.ts'
import { toast, toasts } from './toast.ts'

/** Errors the user has already been told about, some of which are thrown on. */
const told = new WeakSet<object>()

/** Notes that the user has been told about this error, so it is not shown twice. */
export function markTold(error: unknown): void {
  if (typeof error === 'object' && error !== null)
    told.add(error)
}

function report(error: unknown): void {
  if (typeof error === 'object' && error !== null && told.has(error))
    return
  markTold(error)
  console.error(error)
  const message = error instanceof ApiError
    ? error.message
    : 'Something went wrong. Reload the page and try again.'
  // One failure can throw many times over; say it once.
  if (!toasts.some(shown => shown.message === message))
    toast(message, { tone: 'error', duration: 8000 })
}

export function reportErrors(app: App): void {
  app.config.errorHandler = report
  window.addEventListener('unhandledrejection', event => report(event.reason))
}
