// The assistant, as the app talks to it: its chats, photos, change lists and memory.

import type { ChangeApproval, ChangeList, ChatImage, ChatView, MemoryView, NoteScope, TurnEvent, TurnInput } from '../../shared/agent.ts'
import type { Book } from '../../shared/books.ts'
import { MAX_IMAGE_BYTES } from '../../shared/agent.ts'
import { BOOK_INFO } from '../../shared/books.ts'
import { api, ApiError, request } from './api.ts'

/** What each book is called in the assistant's screens: its title in the app. */
export const BOOK_NAMES: Record<Book, string> = {
  supplier: BOOK_INFO.supplier.title,
  customer: BOOK_INFO.customer.title,
  government: BOOK_INFO.government.title,
}

/** "2026-01-28" -> "28/1/2026", as the user writes dates. */
export function shortDate(date: string | null): string {
  if (!date)
    return ''
  const [year, month, day] = date.split('-')
  return `${Number(day)}/${Number(month)}/${year}`
}

// Chats

const CHAT_KEY = 'agent-chat'

export function rememberedChat(): string | null {
  return localStorage.getItem(CHAT_KEY)
}

export function rememberChat(id: string): void {
  localStorage.setItem(CHAT_KEY, id)
}

export function createChat(): Promise<ChatView> {
  return api<ChatView>('POST', '/agent/chats')
}

export function getChat(id: string): Promise<ChatView> {
  return api<ChatView>('GET', `/agent/chats/${id}`)
}

/**
 * Runs a turn, calling `onEvent` for each event as it arrives. A dropped
 * connection throws; the turn itself carries on on the server.
 */
export async function sendTurn(chatId: string, input: TurnInput, onEvent: (event: TurnEvent) => void): Promise<void> {
  const response = await request('POST', `/agent/chats/${chatId}/turn`, input)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done)
        break
      buffer += value
      let end = buffer.indexOf('\n')
      while (end !== -1) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (line)
          onEvent(JSON.parse(line) as TurnEvent)
        end = buffer.indexOf('\n')
      }
    }
  }
  catch {
    throw new ApiError(0, 'The connection dropped. The assistant may still be working, so wait a moment.')
  }
}

// Photos

/** The longest side and the most pixels the model reads at full detail. */
const LONG_EDGE = 2576
const MAX_PIXELS = 3_700_000
const PREVIEW_EDGE = 800

function fit(width: number, height: number, edge: number, pixels: number): { width: number, height: number } {
  const scale = Math.min(1, edge / Math.max(width, height), Math.sqrt(pixels / (width * height)))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function toJpeg(image: ImageBitmap, size: { width: number, height: number }, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  canvas.getContext('2d')!.drawImage(image, 0, 0, size.width, size.height)
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob
      ? resolve(blob)
      : reject(new Error('Could not read this photo.')),
    'image/jpeg',
    quality,
  ))
}

export interface PreparedPhoto {
  photo: Blob
  preview: Blob
  width: number
  height: number
}

/** Shrinks a photo to what the model reads, and makes a small copy to show in the chat. */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  let image: ImageBitmap
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  }
  catch {
    throw new ApiError(400, 'This file can\'t be opened. Send a JPEG, PNG or WebP photo.')
  }
  try {
    const size = fit(image.width, image.height, LONG_EDGE, MAX_PIXELS)
    let photo = await toJpeg(image, size, 0.85)
    if (photo.size > MAX_IMAGE_BYTES)
      photo = await toJpeg(image, size, 0.7)
    const preview = await toJpeg(image, fit(image.width, image.height, PREVIEW_EDGE, Infinity), 0.72)
    return { photo, preview, ...size }
  }
  finally {
    image.close()
  }
}

export function uploadPhoto(chatId: string, prepared: PreparedPhoto): Promise<ChatImage> {
  const form = new FormData()
  form.set('photo', prepared.photo, 'photo.jpg')
  form.set('preview', prepared.preview, 'preview.jpg')
  form.set('width', String(prepared.width))
  form.set('height', String(prepared.height))
  return api<ChatImage>('POST', `/agent/chats/${chatId}/images`, form)
}

export function photoUrl(id: string): string {
  return `/api/agent/images/${id}`
}

// Change lists

export function getChangeList(id: string): Promise<ChangeList> {
  return api<ChangeList>('GET', `/agent/changes/${id}`)
}

export function applyChangeList(id: string, approval: ChangeApproval): Promise<ChangeList> {
  return api<ChangeList>('POST', `/agent/changes/${id}/apply`, approval)
}

export function cancelChangeList(id: string): Promise<ChangeList> {
  return api<ChangeList>('POST', `/agent/changes/${id}/cancel`)
}

// Memory

export function getMemory(): Promise<MemoryView> {
  return api<MemoryView>('GET', '/agent/memory')
}

export function addNote(text: string, scope: NoteScope): Promise<MemoryView> {
  return api<MemoryView>('POST', '/agent/memory/notes', { text, scope })
}

export function editNote(id: string, changes: { text?: string, scope?: NoteScope }): Promise<MemoryView> {
  return api<MemoryView>('PATCH', `/agent/memory/notes/${id}`, changes)
}

export function deleteNote(id: string): Promise<MemoryView> {
  return api<MemoryView>('DELETE', `/agent/memory/notes/${id}`)
}

export function deleteAlias(id: string): Promise<MemoryView> {
  return api<MemoryView>('DELETE', `/agent/memory/aliases/${id}`)
}

export function undoMemory(logId: number): Promise<MemoryView> {
  return api<MemoryView>('POST', `/agent/memory/log/${logId}/undo`)
}
