// The Claude API, behind a small interface so tests can stand in for it.

import Anthropic, { toFile } from '@anthropic-ai/sdk'
import { HttpError } from '../http.ts'

export interface TurnRequest {
  system: string
  messages: Anthropic.MessageParam[]
  tools: Anthropic.Tool[]
}

export interface Model {
  /** One call to the model, streaming its text as it is written. */
  turn: (request: TurnRequest, onText: (delta: string) => void) => Promise<Anthropic.Message>
  /** Keeps a photo with the Files API, for messages to name by id. */
  upload: (photo: Blob, name: string) => Promise<{ fileId: string, expiresAt: number }>
}

export const DEFAULT_MODEL = 'claude-sonnet-5-6'

/** Photos are kept for the longest the Files API allows: 90 days. */
const PHOTO_SECONDS = 7_776_000

export function anthropicModel(env: { ANTHROPIC_API_KEY?: string, AGENT_MODEL?: string }): Model {
  const apiKey = env.ANTHROPIC_API_KEY?.trim()
  if (!apiKey)
    throw new HttpError(503, 'The assistant isn\'t set up yet: the server has no ANTHROPIC_API_KEY.')
  const client = new Anthropic({ apiKey, maxRetries: 2 })
  const model = env.AGENT_MODEL?.trim() || DEFAULT_MODEL
  return {
    async turn(request, onText) {
      // Streamed, so a long answer never runs into a request timeout.
      const stream = client.messages.stream({
        model,
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        // Caches everything up to the last message, so each step of a turn
        // pays full price only for what it adds.
        cache_control: { type: 'ephemeral' },
        system: request.system,
        tools: request.tools,
        messages: request.messages,
      })
      stream.on('text', onText)
      return stream.finalMessage()
    },
    async upload(photo, name) {
      const file = await client.files.upload({
        file: await toFile(photo, name, { type: photo.type }),
        expires_in_seconds: PHOTO_SECONDS,
      })
      const expiresAt = file.expires_at
        ? Date.parse(file.expires_at)
        : Date.now() + PHOTO_SECONDS * 1000
      return { fileId: file.id, expiresAt }
    },
  }
}

/** What to tell the user when the API call failed, in the assistant's language. */
export function apiProblem(error: unknown): string | null {
  if (!(error instanceof Anthropic.APIError))
    return null
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError)
    return 'The assistant\'s API key is wrong or has no access. Check ANTHROPIC_API_KEY on the server.'
  if (error instanceof Anthropic.RateLimitError)
    return 'The assistant is busy right now. Try again in a minute.'
  if (error instanceof Anthropic.BadRequestError)
    return `The assistant\'s request was refused: ${error.message}`
  if (error.status === undefined)
    return 'Can\'t reach the assistant\'s server. Check the connection and try again.'
  return `The assistant\'s server had an error (${error.status}). Try again later.`
}
