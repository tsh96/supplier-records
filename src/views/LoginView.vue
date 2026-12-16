<script setup lang="ts">
import { ref } from 'vue'
import IconKey from '~icons/lucide/key-round'
import AppSpinner from '~/components/AppSpinner.vue'
import { ApiError } from '~/lib/api.ts'
import { session, signIn } from '~/lib/store.ts'

const token = ref('')
const error = ref('')
const busy = ref(false)

async function submit(): Promise<void> {
  if (!token.value.trim() || busy.value)
    return
  busy.value = true
  error.value = ''
  try {
    await signIn(token.value.trim())
    token.value = ''
  }
  catch (failure) {
    error.value = failure instanceof ApiError
      ? failure.message
      : 'Sign-in failed.'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="grid min-h-dvh place-items-center px-4 py-10">
    <form class="card w-full max-w-sm p-6 sm:p-7" @submit.prevent="submit">
      <img src="/favicon.svg" alt="" class="size-10">
      <h1 class="mt-5 text-lg font-semibold tracking-tight">
        Supplier Records
      </h1>
      <p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Enter your access token to open your records.
      </p>

      <!-- Lets password managers file the token under a name. -->
      <input type="text" name="username" autocomplete="username" value="supplier-records" class="sr-only" tabindex="-1" aria-hidden="true" readonly>

      <label class="label mt-6 block" for="token">Access token</label>
      <div class="relative mt-1.5">
        <IconKey class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
        <input
          id="token"
          v-model="token"
          type="password"
          name="password"
          autocomplete="current-password"
          class="input pl-9"
          :aria-invalid="!!error"
          aria-describedby="token-error"
          autofocus
          required
        >
      </div>
      <p v-if="error || session.error" id="token-error" class="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">
        {{ error || session.error }}
      </p>

      <button type="submit" class="btn btn-primary mt-5 w-full" :disabled="busy || !token.trim()">
        <AppSpinner v-if="busy" class="size-4" />
        {{ busy ? 'Signing in…' : 'Sign in' }}
      </button>
    </form>
  </main>
</template>
