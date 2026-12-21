import { reactive } from 'vue'

export interface ConfirmOptions {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

export const confirmState = reactive({
  open: false,
  options: { title: '' } as ConfirmOptions,
  resolve: null as ((value: boolean) => void) | null,
})

/** Shows the app's confirm dialog and resolves with the choice. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  confirmState.resolve?.(false)
  return new Promise((resolve) => {
    confirmState.options = options
    confirmState.resolve = resolve
    confirmState.open = true
  })
}

export function settleConfirm(value: boolean): void {
  confirmState.resolve?.(value)
  confirmState.resolve = null
  confirmState.open = false
}
