import { reactive } from 'vue'

/** App-wide UI state that more than one view can open. */
export const ui = reactive({
  newSupplierOpen: false,
})
