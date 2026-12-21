// Chats with the assistant: storing the conversation, showing it, and running
// a turn. A turn calls the model, runs the tools it asks for and calls it
// again, until it replies, proposes changes and replies, or asks the user
// something. The conversation is only ever added to, step by step, so a turn
// cut short can carry on from the last step that was stored.

import type Anthropic from '@anthropic-ai/sdk'
import type { AskOption, ChatImage, ChatStatus, ChatView, TranscriptItem, TurnEvent, TurnInput } from '../../shared/agent.ts'
import type { Model } from './model.ts'
import type { AskInput } from './tools.ts'
import { MAX_IMAGE_BYTES, MAX_IMAGES, MAX_PREVIEW_BYTES } from '../../shared/agent.ts'
import { HttpError } from '../http.ts'
import { listsOfChat } from './changes.ts'
import { listNotes, logEntries, notesText } from './memory.ts'
import { apiProblem } from './model.ts'
import { memoryChangedNotice, systemPrompt } from './prompt.ts'
import { isToolName, MEMORY_TOOLS, runTool, TOOL_STATUS, TOOLS } from './tools.ts'

/** A turn that has not moved on for this long is taken to have stopped. */
const STALE_MS = 3 * 60_000
/** Model calls in one turn, at most. */
const MAX_STEPS = 16

type Role = 'user' | 'assistant' | 'system'
type Content = Anthropic.ContentBlockParam[]

interface Meta {
  /** The question this user message answers. */
  answerTo?: string
  /** The app's own, such as tool results: not shown. */
  hidden?: boolean
}

interface Stored {
  seq: number
  role: Role
  content: Content
  meta: Meta
}

interface ChatRow {
  id: string
  createdAt: number
  system: string
  memoryTold: string
  runningAt: number | null
  waiting: string | null
  notices: string
}

const CHAT_COLUMNS = `id, created_at AS createdAt, system, memory_told AS memoryTold, running_at AS runningAt, waiting, notices`

/** What the model waits on while a question is open. */
interface Waiting {
  askId: string
  /** Results of the other tools called alongside the question. */
  results: Anthropic.ToolResultBlockParam[]
}

async function chatRow(db: D1Database, id: string): Promise<ChatRow> {
  const row = await db.prepare(`SELECT ${CHAT_COLUMNS} FROM agent_chats WHERE id = ?1`).bind(id).first<ChatRow>()
  if (!row)
    throw new HttpError(404, 'Chat not found.')
  return row
}

async function loadMessages(db: D1Database, chatId: string): Promise<Stored[]> {
  const { results } = await db.prepare('SELECT seq, role, content, meta FROM agent_messages WHERE chat_id = ?1 ORDER BY seq')
    .bind(chatId)
    .all<{ seq: number, role: Role, content: string, meta: string }>()
  return results.map(row => ({
    seq: row.seq,
    role: row.role,
    content: JSON.parse(row.content) as Content,
    meta: JSON.parse(row.meta) as Meta,
  }))
}

function appendStatement(db: D1Database, chatId: string, role: Role, content: Content, meta: Meta = {}): D1PreparedStatement {
  return db.prepare(`INSERT INTO agent_messages (chat_id, seq, role, content, meta, created_at)
    VALUES (?1, (SELECT coalesce(max(seq), 0) + 1 FROM agent_messages WHERE chat_id = ?1), ?2, ?3, ?4, ?5)`)
    .bind(chatId, role, JSON.stringify(content), JSON.stringify(meta), Date.now())
}

export async function createChat(db: D1Database): Promise<ChatView> {
  const notes = notesText(await listNotes(db, 'active'))
  const id = crypto.randomUUID()
  const now = Date.now()
  await db.prepare(`INSERT INTO agent_chats (id, created_at, updated_at, system, memory_told) VALUES (?1, ?2, ?2, ?3, ?4)`)
    .bind(id, now, systemPrompt(notes), notes)
    .run()
  return {
    id,
    status: 'idle',
    items: [],
    createdAt: now,
  }
}

export async function recentChats(db: D1Database): Promise<{ id: string, updatedAt: number, title: string }[]> {
  const { results } = await db.prepare(`SELECT c.id, c.updated_at AS updatedAt,
      (SELECT m.content FROM agent_messages m WHERE m.chat_id = c.id AND m.role = 'user' ORDER BY m.seq LIMIT 1) AS first
    FROM agent_chats c ORDER BY c.updated_at DESC LIMIT 20`).all<{ id: string, updatedAt: number, first: string | null }>()
  return results.map((row) => {
    const blocks = row.first
      ? JSON.parse(row.first) as Content
      : []
    const text = blocks.find(block => block.type === 'text')?.text ?? ''
    const photos = blocks.filter(block => block.type === 'image').length
    return {
      id: row.id,
      updatedAt: row.updatedAt,
      title: text.trim().slice(0, 80) || (photos === 0
        ? '(empty chat)'
        : photos === 1
          ? '1 photo'
          : `${photos} photos`),
    }
  })
}

export async function addNotice(db: D1Database, chatId: string, notice: string): Promise<void> {
  if (!notice)
    return
  await db.prepare(`UPDATE agent_chats SET notices = json_insert(notices, '$[#]', ?2) WHERE id = ?1`).bind(chatId, notice).run()
}

// Photos

interface ImageRow {
  id: string
  fileId: string
  expiresAt: number
  width: number
  height: number
}

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']

/** Keeps a photo for a chat: the photo with the Files API, and a small copy here. */
export async function addImage(db: D1Database, model: Model, chatId: string, form: FormData): Promise<ChatImage> {
  await chatRow(db, chatId)
  const photo = form.get('photo')
  const preview = form.get('preview')
  const width = Number(form.get('width'))
  const height = Number(form.get('height'))
  if (!(photo instanceof File) || !(preview instanceof File))
    throw new HttpError(400, 'Expected a photo and its preview.')
  if (!PHOTO_TYPES.includes(photo.type) || !PHOTO_TYPES.includes(preview.type))
    throw new HttpError(400, 'Photos must be JPEG, PNG or WebP.')
  if (photo.size > MAX_IMAGE_BYTES || preview.size > MAX_PREVIEW_BYTES)
    throw new HttpError(413, 'This photo is too large.')
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new HttpError(400, 'Expected the photo\'s size.')
  const { fileId, expiresAt } = await model.upload(photo, photo.name || 'photo.jpg')
  const id = crypto.randomUUID()
  await db.prepare(`INSERT INTO agent_images (id, chat_id, file_id, expires_at, preview, width, height, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
    .bind(id, chatId, fileId, expiresAt, new Uint8Array(await preview.arrayBuffer()), width, height, Date.now())
    .run()
  return { id, width, height }
}

export async function imagePreview(db: D1Database, id: string): Promise<Uint8Array> {
  const row = await db.prepare('SELECT preview FROM agent_images WHERE id = ?1').bind(id).first<{ preview: ArrayBuffer | number[] }>()
  if (!row)
    throw new HttpError(404, 'Photo not found.')
  return new Uint8Array(row.preview)
}

async function chatImages(db: D1Database, chatId: string): Promise<ImageRow[]> {
  const { results } = await db.prepare(`SELECT id, file_id AS fileId, expires_at AS expiresAt, width, height FROM agent_images WHERE chat_id = ?1`)
    .bind(chatId)
    .all<ImageRow>()
  return results
}

// Showing a chat

function toolUses(message: Stored): Anthropic.ToolUseBlockParam[] {
  return message.content.filter((block): block is Anthropic.ToolUseBlockParam => block.type === 'tool_use')
}

function texts(message: Stored): string {
  return message.content
    .filter((block): block is Anthropic.TextBlockParam => block.type === 'text')
    .map(block => block.text)
    .join('\n\n')
    .trim()
}

function statusOf(chat: ChatRow, messages: Stored[]): ChatStatus {
  if (chat.runningAt !== null && chat.runningAt > Date.now() - STALE_MS)
    return 'running'
  if (chat.waiting)
    return 'waiting'
  const last = messages.at(-1)
  if (!last)
    return 'idle'
  if (last.role !== 'assistant' || toolUses(last).length > 0)
    return 'interrupted'
  return 'idle'
}

export async function chatView(db: D1Database, chatId: string): Promise<ChatView> {
  const chat = await chatRow(db, chatId)
  const [messages, lists, log, images] = await Promise.all([
    loadMessages(db, chatId),
    listsOfChat(db, chatId),
    logEntries(db, { chatId }),
    chatImages(db, chatId),
  ])
  const imageByFile = new Map(images.map(image => [image.fileId, image]))
  const items: TranscriptItem[] = []
  const asks = new Map<string, Extract<TranscriptItem, { kind: 'ask' }>>()
  for (const message of messages) {
    if (message.role === 'system' || message.meta.hidden)
      continue
    const id = `m${message.seq}`
    if (message.role === 'user') {
      const text = texts(message)
      const photos: ChatImage[] = []
      for (const block of message.content) {
        if (block.type === 'image' && block.source.type === 'file') {
          const image = imageByFile.get(block.source.file_id)
          if (image)
            photos.push({ id: image.id, width: image.width, height: image.height })
        }
      }
      const ask = message.meta.answerTo
        ? asks.get(message.meta.answerTo)
        : undefined
      if (ask)
        ask.answer = text
      if ((!ask && text) || photos.length) {
        items.push({
          kind: 'user',
          id,
          text: ask ? '' : text,
          images: photos,
        })
      }
      continue
    }
    let reply = ''
    const flush = (): void => {
      if (reply.trim()) {
        items.push({
          kind: 'assistant',
          id: `${id}-${items.length}`,
          text: reply.trim(),
        })
      }
      reply = ''
    }
    for (const block of message.content) {
      if (block.type === 'text') {
        reply += `${block.text}\n`
        continue
      }
      if (block.type !== 'tool_use')
        continue
      flush()
      if (block.name === 'ask') {
        const input = block.input as Partial<AskInput>
        const item: Extract<TranscriptItem, { kind: 'ask' }> = {
          kind: 'ask',
          id: block.id,
          question: input.question ?? '',
          context: input.context ?? '',
          options: (input.options ?? []).map((option): AskOption => ({ label: option.label, description: option.description ?? '' })),
          multiSelect: input.multiSelect ?? false,
          answer: null,
        }
        asks.set(block.id, item)
        items.push(item)
      }
      else if (block.name === 'propose_changes') {
        const list = lists.get(block.id)
        if (list)
          items.push({ kind: 'changes', id: block.id, list })
      }
      else if (MEMORY_TOOLS.has(block.name)) {
        for (const entry of log.filter(entry => entry.toolUseId === block.id)) {
          items.push({
            kind: 'memory',
            id: `${block.id}-${entry.id}`,
            logId: entry.id,
            text: entry.text,
            undone: entry.undone,
          })
        }
      }
    }
    flush()
  }
  return {
    id: chatId,
    status: statusOf(chat, messages),
    items,
    createdAt: chat.createdAt,
  }
}

// Running a turn

/**
 * The messages as the API takes them. A system message has to come right
 * before a reply, so one left behind by a turn that failed before the reply
 * moves after the user messages that came next. The move is the same on every
 * call, so what the model saw before stays as it was.
 */
function forApi(messages: Stored[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = []
  let held: Anthropic.MessageParam[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      held.push({ role: 'system', content: message.content as Anthropic.TextBlockParam[] })
      continue
    }
    if (message.role === 'assistant') {
      out.push(...held)
      held = []
    }
    out.push({ role: message.role, content: message.content })
  }
  out.push(...held)
  return out
}

function interrupted(uses: Anthropic.ToolUseBlockParam[]): Anthropic.ToolResultBlockParam[] {
  return uses.map(use => ({
    type: 'tool_result',
    tool_use_id: use.id,
    is_error: true,
    content: 'This call was cut off before it finished. Call it again if you still need it.',
  }))
}

async function imageBlocks(db: D1Database, chatId: string, ids: string[]): Promise<Anthropic.ImageBlockParam[]> {
  if (ids.length > MAX_IMAGES)
    throw new HttpError(400, `Send at most ${MAX_IMAGES} photos at a time.`)
  const images = new Map((await chatImages(db, chatId)).map(image => [image.id, image]))
  return ids.map((id) => {
    const image = images.get(id)
    if (!image)
      throw new HttpError(400, 'A photo is missing. Add it again.')
    return {
      type: 'image',
      source: { type: 'file', file_id: image.fileId },
    }
  })
}

function answerText(input: TurnInput): string {
  const picked = input.choices?.length
    ? `I chose: ${input.choices.join(', ')}`
    : ''
  return [
    picked,
    input.text.trim(),
  ].filter(Boolean).join('\n')
}

/** What the user's input adds to the conversation, and the notices that go with it. */
async function userAdditions(db: D1Database, chat: ChatRow, messages: Stored[], input: TurnInput): Promise<D1PreparedStatement[]> {
  const statements: D1PreparedStatement[] = []
  const last = messages.at(-1)
  const open = last?.role === 'assistant'
    ? toolUses(last)
    : []
  const waiting = chat.waiting
    ? JSON.parse(chat.waiting) as Waiting
    : null

  if (input.resume) {
    if (waiting)
      throw new HttpError(409, 'The assistant is waiting for an answer.')
    if (open.length)
      statements.push(appendStatement(db, chat.id, 'user', interrupted(open), { hidden: true }))
  }
  else {
    const text = waiting
      ? answerText(input)
      : input.text.trim()
    const photos = await imageBlocks(db, chat.id, input.images)
    if (!text && photos.length === 0)
      throw new HttpError(400, 'Write something or add a photo.')
    const content: Content = []
    let meta: Meta = {}
    if (waiting) {
      content.push(...waiting.results, {
        type: 'tool_result',
        tool_use_id: waiting.askId,
        content: 'The user answered in the message that follows this result.',
      })
      meta = { answerTo: waiting.askId }
    }
    else if (open.length) {
      content.push(...interrupted(open))
    }
    content.push(...photos)
    if (text)
      content.push({ type: 'text', text })
    statements.push(appendStatement(db, chat.id, 'user', content, meta))
  }

  // What happened since the model's last turn.
  const notices = JSON.parse(chat.notices) as string[]
  const notes = notesText(await listNotes(db, 'active'))
  if (notes !== chat.memoryTold)
    notices.push(memoryChangedNotice(notes))
  if (notices.length) {
    statements.push(appendStatement(db, chat.id, 'system', [
      {
        type: 'text',
        text: notices.join('\n\n'),
      },
    ], { hidden: true }))
  }
  statements.push(db.prepare(`UPDATE agent_chats SET notices = '[]', waiting = NULL, memory_told = ?2, updated_at = ?3 WHERE id = ?1`)
    .bind(chat.id, notes, Date.now()))
  return statements
}

function photoExpired(images: ImageRow[], messages: Stored[]): boolean {
  const used = new Set<string>()
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'image' && block.source.type === 'file')
        used.add(block.source.file_id)
    }
  }
  return images.some(image => used.has(image.fileId) && image.expiresAt < Date.now() + 60_000)
}

export interface Turn {
  /** Runs the turn to its end, sending what happens to `emit`. */
  run: (emit: (event: TurnEvent) => void) => Promise<void>
}

/**
 * Starts a turn of a chat: takes the chat's lock and stores what the user
 * sent. Only one turn of a chat runs at a time; one that stopped moving is
 * taken over. A problem with the input is thrown here, before anything runs.
 */
export async function beginTurn(db: D1Database, model: Model, chatId: string, input: TurnInput): Promise<Turn> {
  const token = crypto.randomUUID()
  const now = Date.now()
  const claimed = await db.prepare(`UPDATE agent_chats SET running_at = ?2, running_token = ?3
    WHERE id = ?1 AND (running_at IS NULL OR running_at < ?4) RETURNING id`).bind(chatId, now, token, now - STALE_MS).first()
  if (!claimed) {
    await chatRow(db, chatId)
    throw new HttpError(409, 'The assistant is still answering the last message. Wait a moment.')
  }
  const release = (): Promise<unknown> => db.prepare('UPDATE agent_chats SET running_at = NULL, running_token = NULL, updated_at = ?3 WHERE id = ?1 AND running_token = ?2')
    .bind(chatId, token, Date.now())
    .run()
  let chat: ChatRow
  let idle = false
  try {
    chat = await chatRow(db, chatId)
    const before = await loadMessages(db, chatId)
    const last = before.at(-1)
    // Nothing left to carry on with: the last turn ended with a reply.
    idle = Boolean(input.resume && !chat.waiting && (!last || (last.role === 'assistant' && toolUses(last).length === 0)))
    if (!idle)
      await db.batch(await userAdditions(db, chat, before, input))
  }
  catch (error) {
    await release()
    throw error
  }
  return {
    async run(emit) {
      try {
        if (!idle) {
          emit({ type: 'step' })
          await loop(db, model, chat, token, emit)
        }
      }
      finally {
        await release()
      }
    },
  }
}

async function loop(db: D1Database, model: Model, chat: ChatRow, token: string, emit: (event: TurnEvent) => void): Promise<void> {
  // Each step keeps the lock fresh, and stops if another request took it over.
  const stillMine = async (): Promise<boolean> => {
    const row = await db.prepare('UPDATE agent_chats SET running_at = ?2 WHERE id = ?1 AND running_token = ?3 RETURNING id')
      .bind(chat.id, Date.now(), token)
      .first()
    return row !== null
  }
  for (let step = 0; step < MAX_STEPS; step++) {
    if (!await stillMine())
      return
    const messages = await loadMessages(db, chat.id)
    if (photoExpired(await chatImages(db, chat.id), messages)) {
      emit({ type: 'error', message: 'The photos in this chat have expired (photos are kept for 90 days). Start a new chat.' })
      return
    }
    const latest = messages.at(-1)
    emit({
      type: 'status',
      text: step === 0 && latest?.content.some(block => block.type === 'image')
        ? 'Looking at the photos…'
        : 'Thinking…',
    })
    let reply: Anthropic.Message
    try {
      reply = await callModel(model, chat.system, messages, emit)
    }
    catch (error) {
      const problem = apiProblem(error)
      if (!problem)
        throw error
      emit({ type: 'error', message: problem })
      return
    }
    if (reply.stop_reason === 'refusal') {
      emit({ type: 'error', message: 'The assistant can\'t help with this request. Try saying it another way.' })
      return
    }
    if (reply.stop_reason === 'max_tokens' || reply.stop_reason === 'model_context_window_exceeded') {
      emit({
        type: 'error',
        message: reply.stop_reason === 'max_tokens'
          ? 'The answer was too long and got cut off. Ask for less at a time, such as one page.'
          : 'This chat is too long. Start a new chat.',
      })
      return
    }
    const uses = reply.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
    await appendStatement(db, chat.id, 'assistant', reply.content as Content).run()
    emit({ type: 'step' })
    if (uses.length === 0)
      return

    const results: Anthropic.ToolResultBlockParam[] = []
    let askId: string | null = null
    for (const use of uses) {
      const status = isToolName(use.name)
        ? TOOL_STATUS[use.name]
        : ''
      if (status)
        emit({ type: 'status', text: status })
      const outcome = await runTool({ db, chatId: chat.id, toolUseId: use.id }, use.name, use.input)
      if (outcome.ask && askId === null) {
        askId = use.id
        continue
      }
      results.push({
        type: 'tool_result',
        tool_use_id: use.id,
        content: outcome.ask
          ? 'Ask one question at a time; this one was not shown. Ask it after the user answers the first.'
          : outcome.content,
        ...(outcome.isError
          ? { is_error: true }
          : {}),
      })
      if (outcome.memoryChanged) {
        await db.prepare('UPDATE agent_chats SET memory_told = ?2 WHERE id = ?1')
          .bind(chat.id, notesText(await listNotes(db, 'active')))
          .run()
      }
    }
    if (askId !== null) {
      const waiting: Waiting = { askId, results }
      await db.prepare('UPDATE agent_chats SET waiting = ?2 WHERE id = ?1 AND running_token = ?3')
        .bind(chat.id, JSON.stringify(waiting), token)
        .run()
      emit({ type: 'step' })
      return
    }
    await appendStatement(db, chat.id, 'user', results, { hidden: true }).run()
    emit({ type: 'step' })
  }
  emit({ type: 'error', message: 'The assistant took too many steps and paused. Tap Continue to let it carry on.' })
}

/** One call to the model; a stream cut off mid-way, or a tool input that would not parse, is tried once more. */
async function callModel(model: Model, system: string, messages: Stored[], emit: (event: TurnEvent) => void): Promise<Anthropic.Message> {
  const request = {
    system,
    messages: forApi(messages),
    tools: TOOLS,
  }
  try {
    return await model.turn(request, delta => emit({ type: 'text', delta }))
  }
  catch (error) {
    if (apiProblem(error) !== null)
      throw error
    console.error('Model call failed, trying again', error)
    emit({ type: 'step' })
    return model.turn(request, delta => emit({ type: 'text', delta }))
  }
}
