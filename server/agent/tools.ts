// The tools the assistant calls, and what running each one does. Reads run at
// once; propose_changes only stores a list for the user to confirm; ask stops
// the turn until the user answers. No tool writes to the ledger.

import type Anthropic from '@anthropic-ai/sdk'
import type { Actor } from './memory.ts'
import { z } from 'zod'
import { BOOKS } from '../../shared/books.ts'
import { HttpError } from '../http.ts'
import { checkProposal, ProposalError, proposalInput, saveList } from './changes.ts'
import { findAccounts, findInvoices, listRecords } from './lookup.ts'
import * as memory from './memory.ts'

const book = z.enum(BOOKS)
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD.')

export const askInput = z.object({
  question: z.string().min(1).max(300),
  context: z.string().max(600).optional().describe('The facts the user needs to decide: the line, invoice number, date, amount.'),
  options: z.array(z.object({
    label: z.string().min(1).max(60),
    description: z.string().max(200).optional().describe('What picking it means, in a few words.'),
  })).min(2).max(4),
  multiSelect: z.boolean().optional().describe('True when more than one option can be picked.'),
})

export type AskInput = z.infer<typeof askInput>

const basis = z.string().min(1).max(300).describe('The user\'s own words or choice this comes from, quoted briefly.')

const schemas = {
  find_accounts: z.object({
    names: z.array(z.string().min(1).max(120)).min(1).max(60),
    book: book.optional().describe('Search one book only. Leave out to search all three.'),
  }),
  find_invoices: z.object({
    invoiceNos: z.array(z.string().min(1).max(60)).min(1).max(100),
    book: book.optional(),
  }),
  list_records: z.object({
    accountId: z.string(),
    from: isoDate.optional().describe('Invoice date from, YYYY-MM-DD.'),
    to: isoDate.optional().describe('Invoice date to, YYYY-MM-DD.'),
    unpaidOnly: z.boolean().optional(),
    limit: z.int().min(1).max(200).optional().describe('At most this many, newest first; 50 if left out.'),
  }),
  ask: askInput,
  propose_changes: proposalInput,
  remember_note: z.object({
    text: z.string().min(1).max(memory.MAX_NOTE_LENGTH).describe('One rule, short, in the user\'s language.'),
    scope: z.enum(['all', ...BOOKS]).describe('The book it is about, or all.'),
    basis,
  }),
  update_note: z.object({
    id: z.string(),
    text: z.string().min(1).max(memory.MAX_NOTE_LENGTH),
    basis,
  }),
  retire_note: z.object({
    id: z.string(),
    reason: z.string().min(1).max(300).describe('Why it no longer holds, for the user.'),
  }),
  add_alias: z.object({
    accountId: z.string(),
    alias: z.string().min(1).max(120).describe('The other name, as written on paper.'),
    basis,
  }),
  remove_alias: z.object({
    accountId: z.string(),
    alias: z.string().min(1).max(120),
    basis,
  }),
}

export type ToolName = keyof typeof schemas

const descriptions: Record<ToolName, string> = {
  find_accounts: 'Look up accounts by name in every book at once: the same name, other names kept in memory (aliases), and similar names. Pass every name you need in one call.',
  find_invoices: 'Look up records by invoice number, with or without leading zeros. Pass every invoice number you need in one call.',
  list_records: 'List the records of one account, newest invoice first, with the total count.',
  ask: 'Ask the user to decide something, with 2 to 4 options they tap. They can always type their own answer instead. The turn stops until they answer.',
  propose_changes: 'Show the user a list of changes to confirm: new accounts, renames, merges, new records and edits to records. Nothing is saved until the user confirms it in the app. Put every change of this turn in one call. Records cannot be deleted.',
  remember_note: 'Write a rule into memory, from what the user said or chose. Saved at once; the user can undo it.',
  update_note: 'Rewrite a memory note that has changed or needs more detail.',
  retire_note: 'Stop following a memory note the user says is wrong or no longer holds.',
  add_alias: 'Remember another name an existing account goes by, such as a shortening on paper, once the user confirms it is that account.',
  remove_alias: 'Forget another name of an account, when the user says it was wrong.',
}

function inputSchema(schema: z.ZodType): Anthropic.Tool.InputSchema {
  const { $schema: _, ...json } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
  return json as Anthropic.Tool.InputSchema
}

export const TOOLS: Anthropic.Tool[] = (Object.keys(schemas) as ToolName[]).map(name => ({
  name,
  description: descriptions[name],
  input_schema: inputSchema(schemas[name]),
  // Streamed as it is written; every input is checked against its schema before it runs.
  eager_input_streaming: true,
}))

/** What the app shows while a tool runs. */
export const TOOL_STATUS: Record<ToolName, string> = {
  find_accounts: 'Looking up accounts…',
  find_invoices: 'Looking up invoices…',
  list_records: 'Reading the records…',
  ask: '',
  propose_changes: 'Putting the change list together…',
  remember_note: 'Remembering…',
  update_note: 'Updating memory…',
  retire_note: 'Updating memory…',
  add_alias: 'Remembering…',
  remove_alias: 'Updating memory…',
}

export const MEMORY_TOOLS = new Set<string>([
  'remember_note',
  'update_note',
  'retire_note',
  'add_alias',
  'remove_alias',
])

export interface ToolContext {
  db: D1Database
  chatId: string
  toolUseId: string
}

export interface ToolOutcome {
  content: string
  isError?: boolean
  /** The question to put to the user; the turn waits for the answer. */
  ask?: AskInput
  /** The memory changed, so the notes the model knows move on. */
  memoryChanged?: boolean
}

function problem(message: string): ToolOutcome {
  return { content: message, isError: true }
}

function json(value: unknown): ToolOutcome {
  return {
    content: JSON.stringify(value),
  }
}

function issues(error: z.ZodError): string {
  return error.issues.slice(0, 8).map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('\n')
}

export function isToolName(name: string): name is ToolName {
  return name in schemas
}

export async function runTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome> {
  if (!isToolName(name))
    return problem(`There is no tool named ${name}.`)
  const parsed = schemas[name].safeParse(input)
  if (!parsed.success)
    return problem(`The input does not fit the tool's schema, or was cut off. Call it again with valid input.\n${issues(parsed.error)}`)
  const actor: Actor = { actor: 'assistant', chatId: ctx.chatId, toolUseId: ctx.toolUseId }
  try {
    switch (name) {
      case 'find_accounts': {
        const input = parsed.data as z.infer<typeof schemas.find_accounts>
        return json(await findAccounts(ctx.db, input.names, input.book ?? null))
      }
      case 'find_invoices': {
        const input = parsed.data as z.infer<typeof schemas.find_invoices>
        return json(await findInvoices(ctx.db, input.invoiceNos, input.book ?? null))
      }
      case 'list_records':
        return json(await listRecords(ctx.db, parsed.data as z.infer<typeof schemas.list_records>))
      case 'ask':
        return { content: '', ask: parsed.data as AskInput }
      case 'propose_changes': {
        const input = parsed.data as z.infer<typeof proposalInput>
        const items = await checkProposal(ctx.db, input)
        await saveList(ctx.db, ctx.chatId, ctx.toolUseId, input.title, items, input.assumptions ?? [])
        await memory.markNotesUsed(ctx.db, input.rulesUsed ?? [])
        return {
          content: `The change list (${items.length} changes) is now in front of the user with a confirm button. Nothing is saved until they confirm; you will hear the result at your next turn. End your turn with one short sentence.`,
        }
      }
      case 'remember_note': {
        const input = parsed.data as z.infer<typeof schemas.remember_note>
        const { note } = await memory.addNote(ctx.db, actor, input)
        return { content: `Saved as note ${note.id}.`, memoryChanged: true }
      }
      case 'update_note': {
        const input = parsed.data as z.infer<typeof schemas.update_note>
        const { note } = await memory.editNote(ctx.db, actor, input.id, { text: input.text, basis: input.basis })
        return { content: `Note ${note.id} now reads: ${note.text}`, memoryChanged: true }
      }
      case 'retire_note': {
        const input = parsed.data as z.infer<typeof schemas.retire_note>
        await memory.retireNote(ctx.db, actor, input.id, input.reason)
        return { content: `Note ${input.id} is retired; it is no longer in your notes.`, memoryChanged: true }
      }
      case 'add_alias': {
        const input = parsed.data as z.infer<typeof schemas.add_alias>
        const { logId } = await memory.addAlias(ctx.db, actor, input)
        return {
          content: logId === null
            ? `"${input.alias}" was already another name of this account.`
            : `Saved: "${input.alias}" now finds account ${input.accountId}.`,
        }
      }
      case 'remove_alias': {
        const input = parsed.data as z.infer<typeof schemas.remove_alias>
        await memory.removeAlias(ctx.db, actor, input)
        return { content: `Removed "${input.alias}" from account ${input.accountId}.` }
      }
    }
  }
  catch (error) {
    if (error instanceof ProposalError)
      return problem(`Nothing was shown to the user. Fix these and call propose_changes again with the whole list:\n${error.message}`)
    if (error instanceof HttpError)
      return problem(error.message)
    throw error
  }
}
