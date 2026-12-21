<script setup lang="ts">
import type { ChangeItem, ChangeList } from '../../shared/agent.ts'
import { computed } from 'vue'
import IconCircleCheck from '~icons/lucide/circle-check'
import IconTriangleAlert from '~icons/lucide/triangle-alert'
import { plural } from '~/lib/format.ts'

const props = defineProps<{ list: ChangeList }>()

/** What one change of each kind is called. */
const KIND_NAMES: Record<ChangeItem['kind'], string> = {
  create_record: 'new record',
  update_record: 'edit',
  create_account: 'new account',
  rename_account: 'rename',
  merge_accounts: 'merge',
}

/** "28 new records · 2 edits · 1 new account" */
const counts = computed(() => {
  const count = new Map<ChangeItem['kind'], number>()
  for (const item of props.list.items)
    count.set(item.kind, (count.get(item.kind) ?? 0) + 1)
  return (Object.keys(KIND_NAMES) as ChangeItem['kind'][])
    .filter(kind => count.has(kind))
    .map(kind => plural(count.get(kind)!, KIND_NAMES[kind]))
    .join(' · ')
})

const unsure = computed(() => props.list.items.reduce((sum, item) => sum + ('unsure' in item
  ? item.unsure.length
  : 0), 0))

const results = computed(() => {
  const all = Object.values(props.list.results)
  return {
    saved: all.filter(result => result.status === 'saved').length,
    skipped: all.filter(result => result.status === 'skipped').length,
    failed: all.filter(result => result.status === 'failed').length,
  }
})

const to = computed(() => `/assistant/changes/${props.list.id}`)
</script>

<template>
  <div class="flex flex-col gap-2.5 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
    <div class="flex flex-col gap-0.5">
      <p class="text-base font-semibold">
        {{ list.title }} · {{ plural(list.items.length, 'change') }}
      </p>
      <p class="text-[13px] text-zinc-600 dark:text-zinc-400">
        {{ counts }}
      </p>
    </div>

    <template v-if="list.status === 'pending'">
      <p v-if="unsure" class="flex items-center gap-2 rounded-lg bg-amber-50 px-2.5 py-2 text-[13px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
        <IconTriangleAlert class="size-4 shrink-0" />
        Not sure about {{ plural(unsure, 'value') }}, marked in yellow. Please check.
      </p>
      <RouterLink :to="to" class="btn h-12 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500">
        Review and confirm
      </RouterLink>
    </template>
    <template v-else-if="list.status === 'cancelled'">
      <p class="text-[13px] text-zinc-500 dark:text-zinc-400">
        Cancelled. Nothing was saved.
      </p>
    </template>
    <template v-else>
      <p class="flex items-center gap-2 text-sm">
        <IconCircleCheck class="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span>
          Saved {{ results.saved }}<template v-if="results.skipped"> · skipped {{ results.skipped }}</template><template v-if="results.failed">
            · <span class="font-medium text-red-600 dark:text-red-400">{{ results.failed }} not saved</span></template>
        </span>
      </p>
      <RouterLink :to="to" class="btn btn-secondary h-10 rounded-xl">
        See results
      </RouterLink>
    </template>
  </div>
</template>
