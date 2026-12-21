import type { TurnEvent } from '../shared/agent.ts'
import { applyList, cancelList, getList } from './agent/changes.ts'
import { addImage, addNotice, beginTurn, chatView, createChat, imagePreview, recentChats } from './agent/chat.ts'
import * as memory from './agent/memory.ts'
import { anthropicModel } from './agent/model.ts'
import { authenticate, clearedSessionCookie, sessionCookie, tokenMatches, tokenProblem } from './auth.ts'
import * as db from './db.ts'
import { errorResponse, HttpError, json, noContent, readJson } from './http.ts'
import { accountCreate, accountMerge, accountUpdate, bookParam, changeApproval, importAccounts, importCommit, importRecords, importStart, ledgerScope, noteCreate, noteUpdate, parse, pendingAccounts, recordCreate, recordPatch, statsQuery, turnInput } from './schema.ts'

interface Context {
  request: Request
  url: URL
  env: Env
  ctx: ExecutionContext
  params: Record<string, string>
}

interface Route {
  method: string
  pattern: URLPattern
  public?: boolean
  handle: (ctx: Context) => Promise<Response>
}

const routes: Route[] = []

function route(method: string, path: string, handle: Route['handle'], options: { public?: boolean } = {}): void {
  routes.push({
    method,
    pattern: new URLPattern({ pathname: `/api${path}` }),
    handle,
    ...options,
  })
}

// Session
route('GET', '/session', async () => noContent())

route('POST', '/session', async ({ request, env }) => {
  const body = await readJson(request) as { token?: unknown }
  const token = typeof body?.token === 'string'
    ? body.token.trim()
    : ''
  if (!token || !(await tokenMatches(env.AUTH_TOKEN, token))) {
    // Slow down guessing; the token itself is long enough to make it hopeless.
    await scheduler.wait(500)
    throw new HttpError(401, 'That token is not correct.')
  }
  return noContent({ 'set-cookie': await sessionCookie(request, env.AUTH_TOKEN) })
}, { public: true })

route('DELETE', '/session', async ({ request }) => noContent({
  'set-cookie': clearedSessionCookie(request),
}), { public: true })

// Accounts of every book, with the totals kept for each

route('GET', '/accounts', async ({ url, env }) => {
  const rev = url.searchParams.get('rev')
  return json(await db.listAccounts(env.DB, rev && /^\d+$/.test(rev)
    ? Number(rev)
    : null))
})

route('POST', '/accounts', async ({ request, env }) => {
  const input = parse(accountCreate, await readJson(request))
  return json(await db.createAccount(env.DB, input), { status: 201 })
})

route('PATCH', '/accounts/:id', async ({ request, env, params }) => {
  const { name } = parse(accountUpdate, await readJson(request))
  return json(await db.renameAccount(env.DB, params.id!, name))
})

route('DELETE', '/accounts/:id', async ({ env, params }) => json(await db.deleteAccount(env.DB, params.id!)))

route('POST', '/accounts/:id/merge', async ({ request, env, params }) => {
  const { into, name } = parse(accountMerge, await readJson(request))
  return json(await db.mergeAccounts(env.DB, params.id!, into, name ?? null))
})

route('GET', '/accounts/:id/records', async ({ url, env, params }) => {
  const scope = ledgerScope(url.searchParams)
  return json(await db.ledgerPage(env.DB, params.id!, scope, url.searchParams.get('cursor')))
})

// Records

route('POST', '/records', async ({ request, env }) => {
  const input = parse(recordCreate, await readJson(request))
  return json(await db.createRecord(env.DB, input), { status: 201 })
})

route('PATCH', '/records/:id', async ({ request, env, params }) => {
  const patch = parse(recordPatch, await readJson(request))
  return json(await db.updateRecord(env.DB, params.id!, patch))
})

route('DELETE', '/records/:id', async ({ env, params }) => json(await db.deleteRecord(env.DB, params.id!)))

// Views across the accounts of a book

const PENDING_PER_ACCOUNT = 500
const SEARCH_LIMIT = 1000

/** `?accounts=["id",…]` for those accounts' pending records, or `?book=&q=` to search a book. */
route('GET', '/pending', async ({ url, env }) => {
  const q = url.searchParams.get('q')?.trim()
  if (q)
    return json(await db.searchPending(env.DB, bookParam(url.searchParams), q.slice(0, 100), SEARCH_LIMIT))
  let ids: unknown
  try {
    ids = JSON.parse(url.searchParams.get('accounts') ?? '')
  }
  catch {
    throw new HttpError(400, 'Expected accounts as a JSON array of ids.')
  }
  const accounts = parse(pendingAccounts, ids)
  return json({ records: await db.pendingRecords(env.DB, accounts, PENDING_PER_ACCOUNT) })
})

route('GET', '/latest', async ({ url, env }) => json({ records: await db.latestInvoices(env.DB, bookParam(url.searchParams), 8) }))

route('GET', '/stats', async ({ url, env }) => {
  const { metric, from, to } = statsQuery(url.searchParams)
  return json({ rows: await db.periodTotals(env.DB, bookParam(url.searchParams), metric, from, to) })
})

// Backup and import

route('GET', '/export', async ({ url, env }) => {
  const after = Number(url.searchParams.get('after') ?? 0)
  if (!Number.isSafeInteger(after) || after < 0)
    throw new HttpError(400, 'Invalid cursor.')
  return json(await db.exportPage(env.DB, after, 5000))
})

route('POST', '/import', async ({ request, env }) => {
  const { book } = parse(importStart, await readJson(request))
  return json({ id: await db.startImport(env.DB, book) }, { status: 201 })
})

route('POST', '/import/:id/accounts', async ({ request, env, params }) => {
  const { seq, accounts } = parse(importAccounts, await readJson(request))
  await db.importAccounts(env.DB, params.id!, seq, accounts)
  return noContent()
})

route('POST', '/import/:id/records', async ({ request, env, params }) => {
  const { seq, records } = parse(importRecords, await readJson(request))
  await db.importRecords(env.DB, params.id!, seq, records)
  return noContent()
})

route('POST', '/import/:id/commit', async ({ request, env, params }) => {
  const expected = parse(importCommit, await readJson(request))
  await db.commitImport(env.DB, params.id!, expected)
  return json(expected)
})

route('DELETE', '/import/:id', async ({ env, params }) => {
  await db.abortImport(env.DB, params.id!)
  return noContent()
})

// The assistant

route('GET', '/agent/chats', async ({ env }) => json({ chats: await recentChats(env.DB) }))

route('POST', '/agent/chats', async ({ env }) => json(await createChat(env.DB), { status: 201 }))

route('GET', '/agent/chats/:id', async ({ env, params }) => json(await chatView(env.DB, params.id!)))

/** A photo for the next message: the photo itself, a small copy to show, and its size. */
route('POST', '/agent/chats/:id/images', async ({ request, env, params }) => {
  let form: FormData
  try {
    form = await request.formData()
  }
  catch {
    throw new HttpError(400, 'Expected the photo as form data.')
  }
  return json(await addImage(env.DB, anthropicModel(env), params.id!, form), { status: 201 })
})

route('GET', '/agent/images/:id', async ({ env, params }) => new Response(await imagePreview(env.DB, params.id!), {
  headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable' },
}))

/**
 * Runs a turn, sending its events as lines of JSON. The turn carries on if
 * the phone drops the connection, and the chat shows where it got to.
 */
route('POST', '/agent/chats/:id/turn', async ({ request, env, ctx, params }) => {
  const input = parse(turnInput, await readJson(request))
  const turn = await beginTurn(env.DB, anthropicModel(env), params.id!, input)
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()
  let open = true
  const emit = (event: TurnEvent): void => {
    if (open)
      writer.write(encoder.encode(`${JSON.stringify(event)}\n`)).catch(() => (open = false))
  }
  ctx.waitUntil(turn.run(emit)
    .catch((error: unknown) => {
      console.error(error)
      emit({
        type: 'error',
        message: error instanceof HttpError
          ? error.message
          : 'Something went wrong on the server. Tap Continue to try again.',
      })
    })
    .finally(() => {
      emit({ type: 'done' })
      return writer.close().catch(() => {})
    }))
  return new Response(readable, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  })
})

route('GET', '/agent/changes/:id', async ({ env, params }) => json(await getList(env.DB, params.id!)))

route('POST', '/agent/changes/:id/apply', async ({ request, env, params }) => {
  const approval = parse(changeApproval, await readJson(request))
  const { list, notice } = await applyList(env.DB, params.id!, approval)
  await addNotice(env.DB, list.chatId, notice)
  return json(list)
})

route('POST', '/agent/changes/:id/cancel', async ({ env, params }) => {
  const { list, notice } = await cancelList(env.DB, params.id!)
  await addNotice(env.DB, list.chatId, notice)
  return json(list)
})

const byUser: memory.Actor = { actor: 'user' }

route('GET', '/agent/memory', async ({ env }) => json(await memory.memoryView(env.DB)))

route('POST', '/agent/memory/notes', async ({ request, env }) => {
  const input = parse(noteCreate, await readJson(request))
  await memory.addNote(env.DB, byUser, { ...input, basis: '' })
  return json(await memory.memoryView(env.DB), { status: 201 })
})

route('PATCH', '/agent/memory/notes/:id', async ({ request, env, params }) => {
  await memory.editNote(env.DB, byUser, params.id!, parse(noteUpdate, await readJson(request)))
  return json(await memory.memoryView(env.DB))
})

route('DELETE', '/agent/memory/notes/:id', async ({ env, params }) => {
  await memory.deleteNote(env.DB, params.id!)
  return json(await memory.memoryView(env.DB))
})

route('DELETE', '/agent/memory/aliases/:id', async ({ env, params }) => {
  await memory.removeAlias(env.DB, byUser, { id: params.id! })
  return json(await memory.memoryView(env.DB))
})

route('POST', '/agent/memory/log/:id/undo', async ({ env, params }) => {
  const id = Number(params.id)
  if (!Number.isSafeInteger(id))
    throw new HttpError(404, 'Nothing to undo.')
  await memory.undo(env.DB, id)
  return json(await memory.memoryView(env.DB))
})

async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url)
  const matches = routes.filter(r => r.pattern.test(url))
  if (matches.length === 0)
    return errorResponse(404, 'Not found.')
  const match = matches.find(r => r.method === request.method)
  if (!match)
    return errorResponse(405, 'Method not allowed.')

  // SameSite=Strict already stops cross-site cookies; this also refuses
  // cross-origin writes that carry a bearer token.
  const origin = request.headers.get('origin')
  if (request.method !== 'GET' && origin && origin !== url.origin)
    return errorResponse(403, 'Cross-origin requests are not allowed.')

  const problem = tokenProblem(env.AUTH_TOKEN)
  if (problem)
    return errorResponse(503, problem)

  let renew: string | undefined
  if (!match.public) {
    const auth = await authenticate(request, env.AUTH_TOKEN)
    if (!auth.ok)
      return errorResponse(401, 'Sign in to continue.')
    renew = auth.renew
  }

  const params = match.pattern.exec(url)?.pathname.groups ?? {}
  const response = await match.handle({
    request,
    url,
    env,
    ctx,
    params: params as Record<string, string>,
  })
  if (renew)
    response.headers.append('set-cookie', renew)
  return response
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost')
    || hostname === '127.0.0.1' || hostname === '[::1]'
}

/** What to run when the database lacks the tables: locally, or on the deployed database. */
function missingSchemaMessage(request: Request): string {
  const command = isLocalHost(new URL(request.url).hostname)
    ? 'pnpm db:migrate:local'
    : 'pnpm db:migrate:remote'
  return `The database is missing tables this version needs. Run ${command}, then try again.`
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleApi(request, env, ctx)
    }
    catch (error) {
      if (error instanceof HttpError)
        return errorResponse(error.status, error.message)
      console.error(error)
      if (db.isMissingSchema(error))
        return errorResponse(503, missingSchemaMessage(request))
      return errorResponse(500, 'Something went wrong on the server.')
    }
  },
} satisfies ExportedHandler<Env>
