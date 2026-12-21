import type Anthropic from '@anthropic-ai/sdk'
import type { Model, TurnRequest } from '../../server/agent/model.ts'
import type { ChangeList, ChatView, MemoryView, TranscriptItem, TurnEvent, TurnInput } from '../../shared/agent.ts'
import type { Book } from '../../shared/books.ts'
import type { LedgerRecord } from '../../shared/types.ts'
import AnthropicClient from '@anthropic-ai/sdk'
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { beginTurn, chatView, createChat } from '../../server/agent/chat.ts'
import { findInvoices } from '../../server/agent/lookup.ts'
import * as memory from '../../server/agent/memory.ts'
import * as ledger from '../../server/db.ts'
import { emptyRecordFields } from '../../shared/types.ts'

const ORIGIN = 'https://records.example'
const TOKEN = 'test-token-0123456789'

function call(path: string, { method = 'GET', json }: { method?: string, json?: unknown } = {}): Promise<Response> {
  const headers = new Headers({ authorization: `Bearer ${TOKEN}` })
  if (json !== undefined)
    headers.set('content-type', 'application/json')
  return exports.default.fetch(new Request(`${ORIGIN}/api${path}`, {
    method,
    headers,
    body: json === undefined
      ? undefined
      : JSON.stringify(json),
  }))
}

async function body<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>
}

beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

// The ledger

async function account(book: Book, name: string): Promise<string> {
  const id = crypto.randomUUID()
  await ledger.createAccount(env.DB, { id, book, name })
  return id
}

async function record(accountId: string, fields: Partial<LedgerRecord> = {}): Promise<string> {
  const id = crypto.randomUUID()
  await ledger.createRecord(env.DB, {
    id,
    accountId,
    ...emptyRecordFields(),
    ...fields,
  })
  return id
}

async function recordById(id: string): Promise<LedgerRecord | null> {
  return env.DB.prepare(`SELECT invoice_no AS invoiceNo, invoice_amount AS invoiceAmount, cheque_date AS chequeDate,
    cheque_amount AS chequeAmount FROM records WHERE id = ?1`).bind(id).first<LedgerRecord>()
}

// A model that answers from a script

type Reply = Anthropic.ContentBlock[] | ((request: TurnRequest) => Anthropic.ContentBlock[])

let toolIds = 0

function say(text: string): Anthropic.TextBlock {
  return { type: 'text', text, citations: null }
}

function use(name: string, input: unknown, id = `toolu_${++toolIds}`): Anthropic.ToolUseBlock {
  return { type: 'tool_use', id, name, input } as Anthropic.ToolUseBlock
}

function scripted(replies: (Reply | Error)[]): { model: Model, requests: TurnRequest[] } {
  const requests: TurnRequest[] = []
  const model: Model = {
    async turn(request, onText) {
      requests.push(structuredClone(request))
      const next = replies.shift()
      if (next === undefined)
        throw new Error('The script has no more replies.')
      if (next instanceof Error)
        throw next
      const content = typeof next === 'function'
        ? next(request)
        : next
      for (const block of content) {
        if (block.type === 'text')
          onText(block.text)
      }
      return {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'fake',
        content,
        stop_reason: content.some(block => block.type === 'tool_use')
          ? 'tool_use'
          : 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      } as unknown as Anthropic.Message
    },
    async upload() {
      return { fileId: `file_${crypto.randomUUID()}`, expiresAt: Date.now() + 86_400_000 }
    },
  }
  return { model, requests }
}

async function turn(model: Model, chatId: string, input: Partial<TurnInput>): Promise<TurnEvent[]> {
  const events: TurnEvent[] = []
  const started = await beginTurn(env.DB, model, chatId, { text: '', images: [], ...input })
  await started.run(event => events.push(event))
  return events
}

/** The blocks of the last message the model was sent. */
function lastBlocks(request: TurnRequest): Anthropic.ContentBlockParam[] {
  const last = request.messages.at(-1)!
  return typeof last.content === 'string'
    ? [
        { type: 'text', text: last.content },
      ]
    : last.content as Anthropic.ContentBlockParam[]
}

function toolResult(request: TurnRequest, toolUseId: string): Anthropic.ToolResultBlockParam {
  for (const message of request.messages) {
    if (typeof message.content === 'string')
      continue
    for (const block of message.content as Anthropic.ContentBlockParam[]) {
      if (block.type === 'tool_result' && block.tool_use_id === toolUseId)
        return block
    }
  }
  throw new Error(`No result for ${toolUseId}.`)
}

function systemNotes(request: TurnRequest): string {
  return request.messages
    .filter(message => (message.role as string) === 'system')
    .map(message => (message.content as Anthropic.TextBlockParam[]).map(block => block.text).join(''))
    .join('\n')
}

function kinds(view: ChatView): TranscriptItem['kind'][] {
  return view.items.map(item => item.kind)
}

describe('a turn', () => {
  it('looks things up and replies, keeping every step', async () => {
    const accountId = await account('supplier', 'Syarikat ABC Sdn Bhd')
    const chat = await createChat(env.DB)
    const find = use('find_accounts', {
      names: ['Syarikat ABC'],
    })
    const { model, requests } = scripted([
      [
        say('我查一下。'),
        find,
      ],
      (request) => {
        const result = toolResult(request, find.id)
        expect(result.is_error).toBeUndefined()
        expect(String(result.content)).toContain(accountId)
        return [
          say('找到了 Syarikat ABC Sdn Bhd。'),
        ]
      },
    ])

    const events = await turn(model, chat.id, { text: '查 ABC' })

    expect(events.filter(event => event.type === 'text').map(event => event.delta).join('')).toBe('我查一下。找到了 Syarikat ABC Sdn Bhd。')
    expect(requests[0]!.system).toContain('Today is')
    expect(requests[1]!.messages).toHaveLength(3)
    const view = await chatView(env.DB, chat.id)
    expect(view.status).toBe('idle')
    expect(view.items).toMatchObject([
      { kind: 'user', text: '查 ABC' },
      { kind: 'assistant', text: '我查一下。' },
      { kind: 'assistant', text: '找到了 Syarikat ABC Sdn Bhd。' },
    ])
  })

  it('tells the model when a tool input does not fit', async () => {
    const chat = await createChat(env.DB)
    const bad = use('list_records', { limit: 5 })
    const { model } = scripted([
      [bad],
      (request) => {
        const result = toolResult(request, bad.id)
        expect(result.is_error).toBe(true)
        expect(String(result.content)).toContain('accountId')
        return [
          say('好。'),
        ]
      },
    ])
    await turn(model, chat.id, { text: '看看' })
  })

  it('waits for an answer to a question, then sends it with the other results', async () => {
    const chat = await createChat(env.DB)
    const ask = use('ask', {
      question: '这是哪一本？',
      options: [
        { label: '供应商' },
        { label: '客户', description: '卖给他们的' },
      ],
    })
    const find = use('find_invoices', {
      invoiceNos: ['42'],
    })
    const { model, requests } = scripted([
      [
        say('有一点要问。'),
        ask,
        find,
      ],
      (request) => {
        const blocks = lastBlocks(request)
        expect(blocks.map(block => block.type)).toEqual(['tool_result', 'tool_result', 'text'])
        expect(toolResult(request, find.id).is_error).toBeUndefined()
        expect(blocks.at(-1)).toEqual({ type: 'text', text: 'I chose: 客户' })
        return [
          say('好，记到客户。'),
        ]
      },
    ])

    await turn(model, chat.id, { text: '记这张' })
    let view = await chatView(env.DB, chat.id)
    expect(view.status).toBe('waiting')
    expect(view.items.at(-1)).toMatchObject({
      kind: 'ask',
      question: '这是哪一本？',
      answer: null,
      multiSelect: false,
    })
    await expect(beginTurn(env.DB, model, chat.id, { text: '', images: [], resume: true })).rejects.toThrow('waiting')

    await turn(model, chat.id, {
      choices: ['客户'],
    })
    expect(requests).toHaveLength(2)
    view = await chatView(env.DB, chat.id)
    expect(view.status).toBe('idle')
    expect(kinds(view)).toEqual([
      'user',
      'assistant',
      'ask',
      'assistant',
    ])
    expect(view.items[2]).toMatchObject({ answer: 'I chose: 客户' })
  })

  it('runs one turn of a chat at a time', async () => {
    const chat = await createChat(env.DB)
    const { model } = scripted([
      [
        say('好。'),
      ],
    ])
    const first = await beginTurn(env.DB, model, chat.id, { text: '一', images: [] })
    await expect(beginTurn(env.DB, model, chat.id, { text: '二', images: [] })).rejects.toThrow('still answering')
    expect((await chatView(env.DB, chat.id)).status).toBe('running')
    await first.run(() => {})
    expect((await chatView(env.DB, chat.id)).status).toBe('idle')
  })

  it('carries on after a failed call, from the last step stored', async () => {
    const chat = await createChat(env.DB)
    const find = use('find_accounts', {
      names: ['X'],
    })
    const { model, requests } = scripted([
      [find],
      new AnthropicClient.APIConnectionError({ message: 'offline' }),
      [
        say('接着做完了。'),
      ],
    ])
    const events = await turn(model, chat.id, { text: '查 X' })
    expect(events).toContainEqual({
      type: 'error',
      message: expect.stringContaining('Can\'t reach'),
    })
    expect((await chatView(env.DB, chat.id)).status).toBe('interrupted')

    await turn(model, chat.id, { resume: true })
    expect(requests[2]!.messages).toEqual(requests[1]!.messages)
    expect((await chatView(env.DB, chat.id)).status).toBe('idle')
  })

  it('answers a call cut off before its result was stored', async () => {
    const chat = await createChat(env.DB)
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO agent_messages (chat_id, seq, role, content, created_at) VALUES (?1, 1, 'user', ?2, 0)`)
        .bind(chat.id, JSON.stringify([
          { type: 'text', text: '查 X' },
        ])),
      env.DB.prepare(`INSERT INTO agent_messages (chat_id, seq, role, content, created_at) VALUES (?1, 2, 'assistant', ?2, 0)`)
        .bind(chat.id, JSON.stringify([
          use('find_accounts', {
            names: ['X'],
          }, 'toolu_cut'),
        ])),
    ])
    const { model } = scripted([
      (request) => {
        expect(toolResult(request, 'toolu_cut')).toMatchObject({ is_error: true })
        return [
          say('再查一次。'),
        ]
      },
    ])
    await turn(model, chat.id, { resume: true })
  })

  it('sends a photo by its file id and shows its small copy', async () => {
    const chat = await createChat(env.DB)
    const form = new FormData()
    form.set('photo', new File([
      new Uint8Array(1000),
    ], 'page.jpg', { type: 'image/jpeg' }))
    form.set('preview', new File([
      new Uint8Array([1, 2, 3]),
    ], 'preview.jpg', { type: 'image/jpeg' }))
    form.set('width', '2000')
    form.set('height', '1500')
    const { addImage } = await import('../../server/agent/chat.ts')
    const { model, requests } = scripted([
      [
        say('看到了。'),
      ],
    ])
    const image = await addImage(env.DB, model, chat.id, form)

    await turn(model, chat.id, {
      images: [image.id],
    })
    expect(lastBlocks(requests[0]!)[0]).toMatchObject({
      type: 'image',
      source: {
        type: 'file',
        file_id: expect.stringMatching(/^file_/),
      },
    })
    const view = await chatView(env.DB, chat.id)
    expect(view.items[0]).toMatchObject({
      kind: 'user',
      text: '',
      images: [
        { id: image.id, width: 2000, height: 1500 },
      ],
    })
    const preview = await call(`/agent/images/${image.id}`)
    expect(new Uint8Array(await preview.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    await expect(turn(model, chat.id, {
      images: ['not-a-photo'],
    })).rejects.toThrow('photo is missing')
  })
})

describe('change lists', () => {
  async function propose(chatId: string, input: unknown): Promise<{ result: Anthropic.ToolResultBlockParam, list: ChangeList | null }> {
    const proposal = use('propose_changes', input)
    let result: Anthropic.ToolResultBlockParam | null = null
    const { model } = scripted([
      [proposal],
      (request) => {
        result = toolResult(request, proposal.id)
        return [
          say('请看清单。'),
        ]
      },
    ])
    await turn(model, chatId, { text: '记这页' })
    const view = await chatView(env.DB, chatId)
    const item = view.items.find(entry => entry.kind === 'changes' && entry.id === proposal.id)
    return {
      result: result!,
      list: item?.kind === 'changes'
        ? item.list
        : null,
    }
  }

  it('applies what the user kept, with their corrections, once', async () => {
    const supplier = await account('supplier', 'Kedai Maju')
    const unpaid = await record(supplier, { invoiceNo: '100', invoiceAmount: 5000, invoiceDate: '2026-01-10' })
    const chat = await createChat(env.DB)
    const { result, list } = await propose(chat.id, {
      title: '照片：一页',
      changes: [
        {
          type: 'create_account',
          ref: 'new-1',
          book: 'government',
          name: 'Sekolah Baru',
        },
        {
          type: 'create_record',
          account: 'new-1',
          invoiceNo: 'A1',
          invoiceDate: '2026-01-28',
          invoiceAmount: '716.00',
          unsure: [
            { field: 'invoiceAmount', question: '716 还是 718？' },
          ],
          source: '第 1 行',
        },
        {
          type: 'create_record',
          account: supplier,
          invoiceNo: '101',
          invoiceAmount: 30,
        },
        {
          type: 'update_record',
          recordId: unpaid,
          set: { chequeDate: '2026-02-01', chequeAmount: '50.00', invoiceNo: '100' },
        },
      ],
      assumptions: ['年份：2026'],
    })
    expect(result.is_error).toBeUndefined()
    expect(list!.status).toBe('pending')
    expect(list!.items.map(item => item.kind)).toEqual([
      'create_account',
      'create_record',
      'create_record',
      'update_record',
    ])
    expect(list!.items[1]).toMatchObject({
      accountName: 'Sekolah Baru',
      fields: { invoiceAmount: 71600 },
      unsure: [
        { field: 'invoiceAmount' },
      ],
    })
    // Only the fields that change are kept.
    expect(list!.items[3]).toMatchObject({
      set: { chequeDate: '2026-02-01', chequeAmount: 5000 },
    })
    expect(Object.keys((list!.items[3] as { set: object }).set)).toEqual(['chequeDate', 'chequeAmount'])
    expect(list!.assumptions).toEqual(['年份：2026'])

    const approval = {
      skip: ['c3'],
      edits: {
        c2: { invoiceAmount: 71800 },
      },
    }
    const applied = await body<ChangeList>(await call(`/agent/changes/${list!.id}/apply`, { method: 'POST', json: approval }))
    expect(applied.status).toBe('applied')
    expect(applied.results).toEqual({
      c1: { status: 'saved' },
      c2: { status: 'saved' },
      c3: { status: 'skipped' },
      c4: { status: 'saved' },
    })
    const created = list!.items[1] as { recordId: string }
    expect(await recordById(created.recordId)).toMatchObject({ invoiceNo: 'A1', invoiceAmount: 71800 })
    expect(await recordById(unpaid)).toMatchObject({ chequeDate: '2026-02-01', chequeAmount: 5000 })

    // Confirming again saves nothing twice.
    const again = await body<ChangeList>(await call(`/agent/changes/${list!.id}/apply`, { method: 'POST', json: approval }))
    expect(again.results).toEqual(applied.results)
    const { count } = (await env.DB.prepare('SELECT COUNT(*) AS count FROM records').first<{ count: number }>())!
    expect(count).toBe(2)

    // The assistant hears what became of it at its next turn.
    const { model } = scripted([
      (request) => {
        const notes = systemNotes(request)
        expect(notes).toContain('3 saved, 1 left out, 0 not saved')
        expect(notes).toContain('corrected')
        expect(notes).toContain('RM 718.00')
        return [
          say('都存好了。'),
        ]
      },
    ])
    await turn(model, chat.id, { text: '好了' })
  })

  it('sends every problem back to the model and shows the user nothing', async () => {
    const supplier = await account('supplier', 'Kedai Maju')
    await account('supplier', 'Kedai Lama')
    const paid = await record(supplier, { invoiceNo: '7', invoiceAmount: 100 })
    const chat = await createChat(env.DB)
    const { result, list } = await propose(chat.id, {
      title: '有问题的',
      changes: [
        {
          type: 'create_record',
          account: supplier,
          invoiceNo: '7',
          invoiceAmount: '1.00',
        },
        {
          type: 'update_record',
          recordId: paid,
          set: { invoiceAmount: '1.00' },
        },
        {
          type: 'create_account',
          ref: 'n',
          book: 'supplier',
          name: 'kedai  lama',
        },
        { type: 'create_record', account: 'nobody', invoiceNo: '8' },
        { type: 'create_record', account: supplier, invoiceDate: '28/1/2026' },
      ],
    })
    expect(result.is_error).toBe(true)
    const text = String(result.content)
    expect(text).toContain('already in this account')
    expect(text).toContain('already has these values')
    expect(text).toContain('already has an account named "Kedai Lama"')
    expect(text).toContain('no account nobody')
    expect(text).toContain('not a date')
    expect(list).toBeNull()
  })

  it('does not overwrite a record changed since the list was made', async () => {
    const supplier = await account('supplier', 'Kedai Maju')
    const changed = await record(supplier, { invoiceNo: '9', invoiceAmount: 100 })
    const chat = await createChat(env.DB)
    const { list } = await propose(chat.id, {
      title: '改金额',
      changes: [
        {
          type: 'update_record',
          recordId: changed,
          set: { invoiceAmount: '2.00' },
        },
      ],
    })
    await ledger.updateRecord(env.DB, changed, { invoiceAmount: 999 })
    const applied = await body<ChangeList>(await call(`/agent/changes/${list!.id}/apply`, { method: 'POST', json: {} }))
    expect(applied.results.c1).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('was just changed elsewhere'),
    })
    expect(await recordById(changed)).toMatchObject({ invoiceAmount: 999 })
  })

  it('cancels a list, which then cannot be confirmed', async () => {
    const supplier = await account('supplier', 'Kedai Maju')
    const chat = await createChat(env.DB)
    const { list } = await propose(chat.id, {
      title: '新发票',
      changes: [
        {
          type: 'create_record',
          account: supplier,
          invoiceNo: '1',
          invoiceAmount: '5',
        },
      ],
    })
    const cancelled = await body<ChangeList>(await call(`/agent/changes/${list!.id}/cancel`, { method: 'POST' }))
    expect(cancelled.status).toBe('cancelled')
    expect((await call(`/agent/changes/${list!.id}/apply`, { method: 'POST', json: {} })).status).toBe(409)
    const { count } = (await env.DB.prepare('SELECT COUNT(*) AS count FROM records').first<{ count: number }>())!
    expect(count).toBe(0)
    const { model } = scripted([
      (request) => {
        expect(systemNotes(request)).toContain('cancelled change list "新发票"')
        return [
          say('好的，不存。'),
        ]
      },
    ])
    await turn(model, chat.id, { text: '算了' })
  })
})

describe('memory', () => {
  it('remembers from a turn, shows it in the chat, and can be undone', async () => {
    const chat = await createChat(env.DB)
    const { model, requests } = scripted([
      [
        use('remember_note', { text: '供应商簿第三栏是支票号', scope: 'supplier', basis: '用户：第三栏是支票号' }),
      ],
      [
        say('记住了。'),
      ],
      (request) => {
        expect(systemNotes(request)).toContain('changed outside this chat')
        expect(systemNotes(request)).toContain('(No notes yet.)')
        return [
          say('好。'),
        ]
      },
    ])
    await turn(model, chat.id, { text: '第三栏是支票号' })
    const view = await chatView(env.DB, chat.id)
    const line = view.items.find(item => item.kind === 'memory')
    expect(line).toMatchObject({ text: 'Remembered: 供应商簿第三栏是支票号', undone: false })

    const fresh = await createChat(env.DB)
    const { system } = (await env.DB.prepare('SELECT system FROM agent_chats WHERE id = ?1').bind(fresh.id).first<{ system: string }>())!
    expect(system).toMatch(/\[n-\w+\] \(supplier book\) 供应商簿第三栏是支票号/)

    const after = await body<MemoryView>(await call(`/agent/memory/log/${(line as { logId: number }).logId}/undo`, { method: 'POST' }))
    expect(after.notes).toEqual([])
    expect((await chatView(env.DB, chat.id)).items.find(item => item.kind === 'memory')).toMatchObject({ undone: true })
    // The model already knew the note, so it is told it is gone.
    await turn(model, chat.id, { text: '还有' })
    expect(requests).toHaveLength(3)
  })

  it('undoes an edit only while the note is as the edit left it', async () => {
    const actor: memory.Actor = { actor: 'user' }
    const { note } = await memory.addNote(env.DB, actor, { text: '一', scope: 'all', basis: '' })
    const { logId } = await memory.editNote(env.DB, actor, note.id, { text: '二' })
    await memory.editNote(env.DB, actor, note.id, { text: '三' })
    await expect(memory.undo(env.DB, logId)).rejects.toThrow('changed again')
    const { logId: retired } = await memory.retireNote(env.DB, actor, note.id, '不对')
    expect(memory.notesText(await memory.listNotes(env.DB))).toBe('(No notes yet.)')
    await memory.undo(env.DB, retired)
    expect((await memory.listNotes(env.DB))[0]).toMatchObject({ text: '三', status: 'active' })
  })

  it('keeps other names that find one account each', async () => {
    const actor: memory.Actor = { actor: 'assistant', chatId: null }
    const abc = await account('supplier', 'Syarikat ABC')
    await account('supplier', 'Kedai Lama')
    const shop = await account('customer', 'ABC')
    await expect(memory.addAlias(env.DB, actor, { accountId: abc, alias: 'syarikat abc', basis: '' })).rejects.toThrow('own name')
    await expect(memory.addAlias(env.DB, actor, { accountId: abc, alias: 'KEDAI LAMA', basis: '' })).rejects.toThrow('another supplier')
    // Another book may use the same name.
    await memory.addAlias(env.DB, actor, { accountId: shop, alias: 'SA', basis: '' })
    const { logId } = await memory.addAlias(env.DB, actor, { accountId: abc, alias: 'SA', basis: '用户确认' })
    expect(logId).not.toBeNull()
    const other = await account('supplier', 'Syarikat Lain')
    await expect(memory.addAlias(env.DB, actor, { accountId: other, alias: 's.a.', basis: '' })).rejects.toThrow('already stands for Syarikat ABC')

    const { model } = scripted([])
    const tools = await import('../../server/agent/tools.ts')
    const found = await tools.runTool({ db: env.DB, chatId: 'c', toolUseId: 't' }, 'find_accounts', {
      names: ['SA'],
      book: 'supplier',
    })
    expect(JSON.parse(found.content)).toMatchObject([
      {
        name: 'SA',
        matches: [
          { id: abc, match: 'alias "SA"' },
        ],
      },
    ])
    expect(model).toBeDefined()

    await memory.undo(env.DB, logId!)
    const view = await body<MemoryView>(await call('/agent/memory'))
    expect(view.aliases.map(alias => alias.accountId)).toEqual([shop])
  })

  it('keeps old names on rename and merge, and forgets them on delete', async () => {
    const kept = await account('supplier', 'Kedai Maju')
    const twin = await account('supplier', 'Kdai Maju')
    await memory.addAlias(env.DB, { actor: 'user' }, { accountId: twin, alias: 'KM', basis: '' })
    await ledger.renameAccount(env.DB, kept, 'Kedai Maju Sdn Bhd')
    await ledger.mergeAccounts(env.DB, twin, kept, null)
    const names = async (id: string): Promise<string[]> => {
      const { results } = await env.DB.prepare('SELECT alias FROM account_aliases WHERE account_id = ?1 ORDER BY alias').bind(id).all<{ alias: string }>()
      return results.map(row => row.alias)
    }
    expect(await names(kept)).toEqual(['KM', 'Kdai Maju', 'Kedai Maju'])
    expect(await names(twin)).toEqual([])
    // Renaming back to an old name drops it as another name.
    await ledger.renameAccount(env.DB, kept, 'Kedai Maju')
    expect(await names(kept)).toEqual(['KM', 'Kdai Maju', 'Kedai Maju Sdn Bhd'])
    await ledger.deleteAccount(env.DB, kept)
    expect(await names(kept)).toEqual([])
  })
})

describe('lookups', () => {
  it('finds invoice numbers written with or without leading zeros', async () => {
    const supplier = await account('supplier', 'Kedai Maju')
    await record(supplier, { invoiceNo: '011575', invoiceAmount: 71600 })
    await record(supplier, { invoiceNo: 'INV-9', invoiceAmount: 100 })
    const [bare, named, missing] = await findInvoices(env.DB, ['11575', 'inv-9', '5'], null)
    expect(bare!.records).toMatchObject([
      {
        invoiceNo: '011575',
        invoiceAmount: '716.00',
        account: 'Kedai Maju',
        book: 'supplier',
        paid: false,
      },
    ])
    expect(named!.records).toHaveLength(1)
    expect(missing!.records).toEqual([])
  })
})

describe('routes', () => {
  it('say the assistant is not set up without an API key', async () => {
    const chat = await body<ChatView>(await call('/agent/chats', { method: 'POST' }))
    expect(chat.status).toBe('idle')
    const response = await call(`/agent/chats/${chat.id}/turn`, {
      method: 'POST',
      json: { text: '你好' },
    })
    expect(response.status).toBe(503)
    expect((await body<{ error: string }>(response)).error).toContain('ANTHROPIC_API_KEY')
    // Nothing was stored, and the chat is free.
    expect((await body<ChatView>(await call(`/agent/chats/${chat.id}`))).items).toEqual([])
  })

  it('let the user edit and delete notes', async () => {
    const created = await body<MemoryView>(await call('/agent/memory/notes', {
      method: 'POST',
      json: { text: '  政府簿用学校名  ', scope: 'government' },
    }))
    const id = created.notes[0]!.id
    expect(created.notes[0]).toMatchObject({ text: '政府簿用学校名', scope: 'government' })
    const edited = await body<MemoryView>(await call(`/agent/memory/notes/${id}`, {
      method: 'PATCH',
      json: { text: '政府簿：学校名' },
    }))
    expect(edited.notes[0]!.text).toBe('政府簿：学校名')
    expect(edited.log.map(entry => entry.text)).toEqual(['Changed to: 政府簿：学校名', 'Remembered: 政府簿用学校名'])
    const deleted = await body<MemoryView>(await call(`/agent/memory/notes/${id}`, { method: 'DELETE' }))
    expect(deleted.notes).toEqual([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await call('/agent/memory/notes/nope', {
      method: 'PATCH',
      json: { text: 'x' },
    })).status).toBe(404)
  })
})
