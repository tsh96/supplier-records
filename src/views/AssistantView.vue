<script setup lang="ts">
import type { ChatView, TranscriptItem, TurnInput } from '../../shared/agent.ts'
import type { PreparedPhoto } from '~/lib/agent.ts'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef, watch } from 'vue'
import IconArrowUp from '~icons/lucide/arrow-up'
import IconBookmark from '~icons/lucide/bookmark'
import IconCamera from '~icons/lucide/camera'
import IconImage from '~icons/lucide/image'
import IconNewChat from '~icons/lucide/square-pen'
import IconX from '~icons/lucide/x'
import AppSpinner from '~/components/AppSpinner.vue'
import AskSheet from '~/components/AskSheet.vue'
import AssistantHeader from '~/components/AssistantHeader.vue'
import ChangeListCard from '~/components/ChangeListCard.vue'
import { createChat, getChat, photoUrl, preparePhoto, rememberChat, rememberedChat, sendTurn, undoMemory, uploadPhoto } from '~/lib/agent.ts'
import { ApiError } from '~/lib/api.ts'
import { bookPath, currentBook } from '~/lib/books.ts'
import { toast } from '~/lib/toast.ts'
import { MAX_IMAGES } from '../../shared/agent.ts'

type Ask = Extract<TranscriptItem, { kind: 'ask' }>

function problem(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Something went wrong. Try again.'
}

const chat = ref<ChatView | null>(null)
const loadError = ref('')

async function openChat(): Promise<void> {
  loadError.value = ''
  try {
    const id = rememberedChat()
    let view: ChatView | null = null
    if (id) {
      view = await getChat(id).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404)
          return null
        throw error
      })
    }
    if (!view) {
      view = await createChat()
      rememberChat(view.id)
    }
    chat.value = view
  }
  catch (error) {
    loadError.value = problem(error)
  }
}

/** Loads the chat again; loads run one after another, so the last one wins. */
let loads: Promise<void> = Promise.resolve()
function reload(): Promise<void> {
  loads = loads.then(async () => {
    if (chat.value)
      chat.value = await getChat(chat.value.id)
  }).catch(() => {})
  return loads
}

// A turn

/** A turn running from this page, streaming as it goes. */
const busy = ref(false)
/** A new chat is on its way, and takes the place of this one. */
const starting = ref(false)
const live = reactive({ text: '', status: '' })
const turnError = ref('')
/** What the user just sent, shown until the chat comes back with it. */
const sent = ref<{ text: string, photos: string[] } | null>(null)

async function step(): Promise<void> {
  const shown = live.text.length
  await reload()
  sent.value = null
  live.text = live.text.slice(shown)
}

async function run(input: TurnInput): Promise<boolean> {
  if (!chat.value || busy.value || starting.value)
    return false
  busy.value = true
  turnError.value = ''
  live.text = ''
  live.status = 'Thinking…'
  let heard = false
  const before = chat.value.items.length
  try {
    await sendTurn(chat.value.id, input, (event) => {
      heard = true
      if (event.type === 'text') {
        live.text += event.delta
        live.status = ''
      }
      else if (event.type === 'status') {
        live.status = event.text
      }
      else if (event.type === 'step') {
        void step()
      }
      else if (event.type === 'error') {
        turnError.value = event.message
      }
    })
    return true
  }
  catch (error) {
    turnError.value = problem(error)
    if (heard)
      return true
    // Refused before it started, or never reached the server: then nothing was sent.
    if (!(error instanceof ApiError) || error.status !== 0)
      return false
    await reload()
    return (chat.value?.items.length ?? 0) > before
  }
  finally {
    await reload()
    sent.value = null
    live.text = ''
    live.status = ''
    busy.value = false
  }
}

// Another device or an earlier visit may still be running a turn.
let poll: ReturnType<typeof setInterval> | undefined
watch(() => chat.value?.status === 'running' && !busy.value, (watching) => {
  clearInterval(poll)
  if (watching)
    poll = setInterval(reload, 2500)
})
onBeforeUnmount(() => clearInterval(poll))

// The composer

interface Photo {
  key: number
  url: string
  state: 'preparing' | 'ready' | 'failed'
  id?: string
}

const draft = ref('')
const photos = ref<Photo[]>([])
/** Whether the open question's sheet is up; the user can put it away and answer later. */
const askOpen = ref(true)
const composer = useTemplateRef<HTMLTextAreaElement>('composer')
const camera = useTemplateRef<HTMLInputElement>('camera')
const gallery = useTemplateRef<HTMLInputElement>('gallery')
let photoKeys = 0

async function addPhoto(file: File, photo: Photo): Promise<void> {
  try {
    const prepared: PreparedPhoto = await preparePhoto(file)
    photo.url = URL.createObjectURL(prepared.preview)
    const image = await uploadPhoto(chat.value!.id, prepared)
    photo.id = image.id
    photo.state = 'ready'
  }
  catch (error) {
    photos.value = photos.value.filter(other => other.key !== photo.key)
    toast(problem(error), { tone: 'error' })
  }
}

function onPhotos(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = [
    ...input.files ?? [],
  ]
  input.value = ''
  const room = MAX_IMAGES - photos.value.length
  if (files.length > room)
    toast(`You can send up to ${MAX_IMAGES} photos at a time.`)
  for (const file of files.slice(0, Math.max(room, 0))) {
    const photo = reactive<Photo>({ key: ++photoKeys, url: '', state: 'preparing' })
    photos.value.push(photo)
    void addPhoto(file, photo)
  }
}

function removePhoto(key: number): void {
  const photo = photos.value.find(other => other.key === key)
  if (photo?.url)
    URL.revokeObjectURL(photo.url)
  photos.value = photos.value.filter(other => other.key !== key)
}

const preparing = computed(() => photos.value.some(photo => photo.state === 'preparing'))
const canSend = computed(() => !busy.value && !starting.value && !preparing.value && (draft.value.trim() !== '' || photos.value.length > 0))

async function send(): Promise<void> {
  if (!canSend.value)
    return
  const text = draft.value.trim()
  const kept = photos.value
  sent.value = {
    text,
    photos: kept.map(photo => photo.url),
  }
  draft.value = ''
  photos.value = []
  askOpen.value = false
  const went = await run({
    text,
    images: kept.map(photo => photo.id!),
  })
  if (went) {
    for (const photo of kept)
      URL.revokeObjectURL(photo.url)
  }
  else {
    draft.value = text
    photos.value = kept
  }
}

function onKeydown(event: KeyboardEvent): void {
  // Enter sends on a keyboard; on a phone the return key makes a new line.
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) {
    event.preventDefault()
    void send()
  }
}

// Questions

const items = computed(() => chat.value?.items ?? [])
const openAsk = computed<Ask | null>(() => {
  const last = [...items.value].reverse().find(item => item.kind === 'ask') as Ask | undefined
  return chat.value?.status === 'waiting' && last && last.answer === null
    ? last
    : null
})
watch(() => openAsk.value?.id, () => (askOpen.value = true))

function answer(choices: string[]): void {
  askOpen.value = false
  void run({ text: '', images: [], choices })
}

function typeAnswer(): void {
  askOpen.value = false
  void nextTick(() => composer.value?.focus())
}

// Memory lines

/** The memory changes being undone. */
const undoing = reactive(new Set<number>())

async function undo(logId: number): Promise<void> {
  if (undoing.has(logId))
    return
  undoing.add(logId)
  try {
    await undoMemory(logId)
    await reload()
    toast('Undone')
  }
  catch (error) {
    toast(problem(error), { tone: 'error' })
  }
  finally {
    undoing.delete(logId)
  }
}

// A new chat

async function newChat(): Promise<void> {
  if (busy.value || starting.value)
    return
  starting.value = true
  try {
    const view = await createChat()
    rememberChat(view.id)
    chat.value = view
    turnError.value = ''
    draft.value = ''
    photos.value = []
  }
  catch (error) {
    toast(problem(error), { tone: 'error' })
  }
  finally {
    starting.value = false
  }
}

// Staying at the bottom as the chat grows

const scroller = useTemplateRef<HTMLElement>('scroller')
let pinned = true
function onScroll(): void {
  const element = scroller.value!
  pinned = element.scrollHeight - element.scrollTop - element.clientHeight < 80
}
watch(() => [
  items.value.length,
  live.text,
  live.status,
  sent.value,
  turnError.value,
], () => {
  if (pinned)
    scroller.value?.scrollTo({ top: scroller.value.scrollHeight })
}, { flush: 'post' })
watch(sent, (value) => {
  if (value)
    pinned = true
})

onMounted(async () => {
  await openChat()
  await nextTick()
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight })
})
</script>

<template>
  <div class="flex h-dvh flex-col bg-zinc-50 dark:bg-zinc-950">
    <AssistantHeader title="Assistant" :back="bookPath(currentBook())" back-label="Back to the ledger" back-on-phones-only>
      <RouterLink to="/assistant/memory" class="btn btn-ghost h-11 gap-1.5 rounded-xl px-3">
        <IconBookmark class="size-4.5" /> Memory
      </RouterLink>
      <button type="button" class="btn btn-ghost size-11 rounded-xl px-0" :aria-label="starting ? 'Starting a new chat…' : 'New chat'" title="New chat" :disabled="busy || starting" @click="newChat">
        <AppSpinner v-if="starting" class="size-5" />
        <IconNewChat v-else class="size-5" />
      </button>
    </AssistantHeader>

    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto" @scroll.passive="onScroll">
      <div class="mx-auto flex min-h-full max-w-2xl flex-col justify-end gap-3.5 p-4">
        <div v-if="loadError" class="m-auto max-w-xs text-center text-sm">
          <p>{{ loadError }}</p>
          <button type="button" class="btn btn-secondary mt-3" @click="openChat">
            Try again
          </button>
        </div>
        <div v-else-if="!chat" class="m-auto" role="status">
          <AppSpinner class="size-5 text-zinc-400" />
          <span class="sr-only">Loading</span>
        </div>
        <div v-else-if="items.length === 0 && !sent" class="m-auto max-w-xs text-center text-sm text-zinc-600 dark:text-zinc-400">
          <p class="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            What shall we add, look up or change?
          </p>
          <p class="mt-1.5">
            Take a photo of a ledger page, or just type. Changes come as a list for you to check, and nothing is saved until you confirm.
          </p>
        </div>

        <template v-for="item in items" :key="item.id">
          <div v-if="item.kind === 'user'" class="flex max-w-[85%] flex-col gap-1.5 self-end rounded-[18px_18px_6px_18px] bg-indigo-600 p-1.5 text-white">
            <div v-if="item.images.length" class="flex flex-wrap gap-1.5">
              <img
                v-for="image in item.images"
                :key="image.id"
                :src="photoUrl(image.id)"
                :width="image.width"
                :height="image.height"
                alt="Ledger photo"
                class="h-auto max-h-60 w-auto max-w-56 rounded-xl bg-indigo-500 object-cover"
              >
            </div>
            <p v-if="item.text" class="px-2 pt-0.5 pb-1 whitespace-pre-wrap break-words">
              {{ item.text }}
            </p>
          </div>

          <p v-else-if="item.kind === 'assistant'" class="max-w-[92%] whitespace-pre-wrap break-words">
            {{ item.text }}
          </p>

          <div v-else-if="item.kind === 'ask'" class="flex max-w-[85%] flex-col gap-2 self-start rounded-2xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
            <p class="text-[13px] text-zinc-600 dark:text-zinc-400">
              {{ item.question }}
            </p>
            <p v-if="item.answer !== null" class="self-start rounded-full bg-indigo-50 px-2.5 py-0.5 font-medium whitespace-pre-wrap text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-200">
              {{ item.answer.replace(/^I chose: /, 'You chose: ') }}
            </p>
            <button v-else-if="openAsk?.id === item.id" type="button" class="btn btn-secondary self-start" @click="askOpen = true">
              Answer
            </button>
          </div>

          <ChangeListCard v-else-if="item.kind === 'changes'" :list="item.list" class="max-w-md" />

          <div v-else-if="item.kind === 'memory'" class="flex items-center gap-2 text-[13px] text-zinc-600 dark:text-zinc-400">
            <IconBookmark class="size-4 shrink-0" />
            <span class="min-w-0 flex-1" :class="{ 'line-through': item.undone }">{{ item.text }}</span>
            <span v-if="item.undone" class="shrink-0">Undone</span>
            <button v-else type="button" class="btn btn-ghost btn-sm shrink-0 font-semibold text-indigo-600 dark:text-indigo-400" :disabled="undoing.has(item.logId)" @click="undo(item.logId)">
              <AppSpinner v-if="undoing.has(item.logId)" class="size-3.5" />
              {{ undoing.has(item.logId) ? 'Undoing…' : 'Undo' }}
            </button>
          </div>
        </template>

        <div v-if="sent" class="flex max-w-[85%] flex-col gap-1.5 self-end rounded-[18px_18px_6px_18px] bg-indigo-600 p-1.5 text-white opacity-80">
          <div v-if="sent.photos.length" class="flex flex-wrap gap-1.5">
            <img v-for="url in sent.photos" :key="url" :src="url" alt="Ledger photo" class="max-h-60 max-w-56 rounded-xl object-cover">
          </div>
          <p v-if="sent.text" class="px-2 pt-0.5 pb-1 whitespace-pre-wrap break-words">
            {{ sent.text }}
          </p>
        </div>

        <p v-if="live.text" class="max-w-[92%] whitespace-pre-wrap break-words">
          {{ live.text }}
        </p>
        <p v-if="busy || chat?.status === 'running'" class="flex items-center gap-2 text-[13px] text-zinc-500 dark:text-zinc-400" role="status">
          <AppSpinner class="size-4" />
          {{ live.status || 'Working…' }}
        </p>

        <p v-if="turnError" class="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-800 dark:bg-red-500/10 dark:text-red-300" role="alert">
          {{ turnError }}
        </p>
        <div v-if="chat?.status === 'interrupted' && !busy" class="flex items-center gap-3 text-[13px] text-zinc-600 dark:text-zinc-400">
          <span class="flex-1">The assistant stopped before it finished.</span>
          <button type="button" class="btn btn-secondary" @click="run({ text: '', images: [], resume: true })">
            Continue
          </button>
        </div>
      </div>
    </div>

    <form class="shrink-0 border-t border-zinc-200 bg-white px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] dark:border-zinc-800 dark:bg-zinc-900" @submit.prevent="send">
      <div class="mx-auto max-w-2xl">
        <ul v-if="photos.length" class="mb-2 flex gap-2" aria-label="Photos to send">
          <li v-for="photo in photos" :key="photo.key" class="relative size-16 overflow-hidden rounded-lg bg-zinc-100 dark:bg-zinc-800">
            <img v-if="photo.url" :src="photo.url" alt="Photo to send" class="size-full object-cover">
            <span v-if="photo.state === 'preparing'" class="absolute inset-0 grid place-items-center bg-white/60 dark:bg-zinc-900/60">
              <AppSpinner class="size-4" />
              <span class="sr-only">Uploading</span>
            </span>
            <button type="button" class="absolute top-0.5 right-0.5 grid size-6 place-items-center rounded-full bg-zinc-900/70 text-white" aria-label="Remove this photo" @click="removePhoto(photo.key)">
              <IconX class="size-3.5" />
            </button>
          </li>
        </ul>
        <div class="flex items-end gap-1.5">
          <input ref="camera" type="file" accept="image/*" capture="environment" class="hidden" @change="onPhotos">
          <input ref="gallery" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple class="hidden" @change="onPhotos">
          <button type="button" class="grid size-11 shrink-0 place-items-center rounded-full bg-zinc-100 text-zinc-700 hover:bg-zinc-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-300" aria-label="Take a photo" :disabled="!chat || photos.length >= MAX_IMAGES" @click="camera?.click()">
            <IconCamera class="size-5" />
          </button>
          <button type="button" class="grid size-11 shrink-0 place-items-center rounded-full bg-zinc-100 text-zinc-700 hover:bg-zinc-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-300" aria-label="Choose photos" :disabled="!chat || photos.length >= MAX_IMAGES" @click="gallery?.click()">
            <IconImage class="size-5" />
          </button>
          <label for="assistant-message" class="sr-only">Message</label>
          <textarea
            id="assistant-message"
            ref="composer"
            v-model="draft"
            rows="1"
            maxlength="8000"
            class="max-h-36 min-h-11 min-w-0 flex-1 resize-none rounded-[22px] border border-zinc-200 bg-white px-3.5 py-2.5 text-[15px] leading-snug outline-none [field-sizing:content] placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 dark:border-zinc-700 dark:bg-zinc-900"
            :placeholder="openAsk ? 'Type your answer…' : 'Message'"
            @keydown="onKeydown"
          />
          <button type="submit" class="grid size-11 shrink-0 place-items-center rounded-full bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40" aria-label="Send" :disabled="!canSend">
            <IconArrowUp class="size-5" />
          </button>
        </div>
      </div>
    </form>

    <AskSheet v-if="openAsk && askOpen && !busy" :ask="openAsk" :busy="busy" @answer="answer" @other="typeAnswer" @close="askOpen = false" />
  </div>
</template>
