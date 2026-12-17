<script setup lang="ts">
import type { Account } from '../shared/types.ts'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import IconCloudOff from '~icons/lucide/cloud-off'
import AccountDialog from './components/AccountDialog.vue'
import AppSidebar from './components/AppSidebar.vue'
import AppSpinner from './components/AppSpinner.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import OverflowTip from './components/OverflowTip.vue'
import RouteProgress from './components/RouteProgress.vue'
import ToastHost from './components/ToastHost.vue'
import { accountPath, currentBook } from './lib/books.ts'
import { refresh, session, start } from './lib/store.ts'
import { ui } from './lib/ui.ts'
import LoginView from './views/LoginView.vue'

const route = useRoute()
const router = useRouter()
/** On phones a book's account list is its home screen; elsewhere it is a sidebar. */
const isHome = computed(() => route.name === 'home')

onMounted(() => {
  void start()
})

const retrying = ref(false)
async function retry(): Promise<void> {
  retrying.value = true
  try {
    await refresh()
  }
  finally {
    retrying.value = false
  }
}

function onAccountCreated(account: Account): void {
  void router.push(accountPath(account))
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
      <button type="button" class="btn btn-secondary mt-4" :disabled="retrying" @click="retry">
        <AppSpinner v-if="retrying" class="size-4" />
        {{ retrying ? 'Trying…' : 'Try again' }}
      </button>
    </div>
    <p v-else class="flex flex-col items-center gap-3 text-sm text-zinc-500 dark:text-zinc-400" role="status">
      <AppSpinner class="size-5 text-zinc-400" />
      <span class="animate-appear">Loading your records…</span>
    </p>
  </main>

  <div v-else class="md:flex">
    <AppSidebar
      class="shrink-0 md:sticky md:top-0 md:h-dvh md:w-64"
      :class="isHome ? 'flex' : 'max-md:hidden'"
    />
    <main class="min-h-dvh min-w-0 flex-1 pb-[env(safe-area-inset-bottom)]" :class="{ 'max-md:hidden': isHome }">
      <!-- Pages are keyed by book, so switching book starts the page afresh. -->
      <RouterView v-slot="{ Component, route: shown }">
        <component :is="Component" :key="String(shown.params.book ?? shown.name)" />
      </RouterView>
    </main>
  </div>

  <RouteProgress />
  <AccountDialog v-model:open="ui.newAccountOpen" :book="currentBook()" @saved="onAccountCreated" />
  <ConfirmDialog />
  <ToastHost :sync-pill="session.ready && !isHome" />
  <OverflowTip />
</template>
