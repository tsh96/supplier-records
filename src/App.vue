<script setup lang="ts">
import type { Supplier } from '../shared/types.ts'
import { computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import IconCloudOff from '~icons/lucide/cloud-off'
import IconLoader from '~icons/lucide/loader-circle'
import AppSidebar from './components/AppSidebar.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import SupplierDialog from './components/SupplierDialog.vue'
import ToastHost from './components/ToastHost.vue'
import { refresh, session, start } from './lib/store.ts'
import { ui } from './lib/ui.ts'
import LoginView from './views/LoginView.vue'

const route = useRoute()
const router = useRouter()
/** On phones the supplier list is the home screen; elsewhere it is a sidebar. */
const isHome = computed(() => route.name === 'home')

onMounted(() => {
  void start()
})

function onSupplierCreated(supplier: Supplier): void {
  void router.push(`/suppliers/${supplier.id}`)
}
</script>

<template>
  <LoginView v-if="session.auth === 'signed-out'" />

  <main v-else-if="!session.ready" class="grid min-h-dvh place-items-center px-4">
    <div v-if="session.error || session.offline" class="max-w-sm text-center">
      <IconCloudOff class="mx-auto size-6 text-zinc-400" />
      <p class="mt-3 font-medium">
        {{ session.offline ? 'Cannot reach the server' : 'The server is not ready' }}
      </p>
      <p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        {{ session.offline ? 'Check the connection and try again.' : session.error }}
      </p>
      <button type="button" class="btn btn-secondary mt-4" @click="refresh()">
        Try again
      </button>
    </div>
    <IconLoader v-else class="size-5 animate-spin text-zinc-400" aria-label="Loading" />
  </main>

  <div v-else class="md:flex">
    <AppSidebar
      class="shrink-0 md:sticky md:top-0 md:h-dvh md:w-64"
      :class="isHome ? 'flex' : 'max-md:hidden'"
    />
    <main class="min-h-dvh min-w-0 flex-1 pb-[env(safe-area-inset-bottom)]" :class="{ 'max-md:hidden': isHome }">
      <RouterView />
    </main>
  </div>

  <SupplierDialog v-model:open="ui.newSupplierOpen" @saved="onSupplierCreated" />
  <ConfirmDialog />
  <ToastHost />
</template>
