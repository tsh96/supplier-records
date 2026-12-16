<script setup lang="ts">
import { computed, ref } from 'vue'
import IconChart from '~icons/lucide/chart-column'
import IconHourglass from '~icons/lucide/hourglass'
import IconOverview from '~icons/lucide/layout-dashboard'
import IconPlus from '~icons/lucide/plus'
import IconSearch from '~icons/lucide/search'
import IconSettings from '~icons/lucide/settings'
import { useProgressive } from '~/lib/progressive.ts'
import { suppliersByName, totals } from '~/lib/store.ts'
import { ui } from '~/lib/ui.ts'
import SyncIndicator from './SyncIndicator.vue'

const query = ref('')
const suppliers = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q
    ? suppliersByName.value.filter(s => s.name.toLowerCase().includes(q))
    : suppliersByName.value
})
// Thousands of suppliers render a few hundred at a time as the list scrolls.
const { limit, sentinel } = useProgressive({ step: 200, reset: query })
const shown = computed(() => suppliers.value.slice(0, limit.value))
const version = __APP_VERSION__
</script>

<template>
  <aside class="flex min-h-dvh flex-col border-zinc-200/80 bg-zinc-100/70 md:min-h-0 md:border-r dark:border-zinc-800 dark:bg-zinc-900/50">
    <div class="flex h-14 shrink-0 items-center gap-2.5 px-4 pt-[env(safe-area-inset-top)] md:px-5">
      <img src="/favicon.svg" alt="" class="size-7">
      <span class="font-semibold tracking-tight">Supplier Records</span>
    </div>

    <nav class="space-y-0.5 px-3" aria-label="Main">
      <RouterLink to="/" class="nav-link max-md:hidden">
        <IconOverview class="size-4 opacity-70" /> Overview
      </RouterLink>
      <RouterLink to="/overview" class="nav-link md:hidden">
        <IconOverview class="size-4 opacity-70" /> Overview
      </RouterLink>
      <RouterLink to="/pending" class="nav-link">
        <IconHourglass class="size-4 opacity-70" /> Pending
        <span
          v-if="totals.pendingCount"
          class="ml-auto rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800 tabular dark:bg-amber-500/15 dark:text-amber-300"
          :title="`${totals.pendingCount.toLocaleString()} unpaid invoices`"
        >{{ totals.pendingCount.toLocaleString() }}</span>
      </RouterLink>
      <RouterLink to="/statistics" class="nav-link">
        <IconChart class="size-4 opacity-70" /> Statistics
      </RouterLink>
      <RouterLink to="/settings" class="nav-link">
        <IconSettings class="size-4 opacity-70" /> Settings
      </RouterLink>
    </nav>

    <div class="mt-6 flex items-center justify-between px-5 pr-3">
      <h2 class="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
        Suppliers <span class="font-normal tabular">· {{ suppliersByName.length }}</span>
      </h2>
      <button type="button" class="btn btn-ghost btn-sm btn-icon" title="New supplier" aria-label="New supplier" @click="ui.newSupplierOpen = true">
        <IconPlus class="size-4" />
      </button>
    </div>
    <div v-if="suppliersByName.length > 6" class="mt-1.5 px-3">
      <label class="relative block">
        <span class="sr-only">Find a supplier</span>
        <IconSearch class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-400" />
        <input v-model="query" type="search" class="input h-8 pl-8 text-[13px]" placeholder="Find supplier">
      </label>
    </div>

    <ul class="mt-2 flex-1 space-y-px px-3 pb-3 md:overflow-y-auto" aria-label="Suppliers">
      <li v-for="supplier in shown" :key="supplier.id">
        <RouterLink :to="`/suppliers/${supplier.id}`" class="nav-link font-normal">
          <span class="min-w-0 flex-1 truncate">{{ supplier.name }}</span>
          <span
            v-if="supplier.pendingCount"
            class="shrink-0 text-[11px] font-medium text-amber-700 tabular dark:text-amber-400"
            :title="`${supplier.pendingCount} unpaid`"
          >{{ supplier.pendingCount.toLocaleString() }}</span>
        </RouterLink>
      </li>
      <li v-if="shown.length < suppliers.length" :ref="sentinel" class="px-2.5 py-2 text-xs text-zinc-500" aria-hidden="true">
        …
      </li>
      <li v-if="suppliers.length === 0" class="px-2.5 py-8 text-center text-sm text-zinc-500">
        <template v-if="query">
          No supplier matches “{{ query }}”.
        </template>
        <template v-else>
          No suppliers yet.
          <button type="button" class="mt-2 block w-full font-medium text-indigo-600 hover:underline dark:text-indigo-400" @click="ui.newSupplierOpen = true">
            Add your first supplier
          </button>
        </template>
      </li>
    </ul>

    <div class="flex shrink-0 items-center justify-between border-t border-zinc-200/80 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
      <SyncIndicator />
      <span class="tabular">v{{ version }}</span>
    </div>
  </aside>
</template>
