-- The assistant: its chats, the change lists it proposes for the user to
-- confirm, and the memory it keeps of how the user's paper ledgers are laid
-- out and what accounts are called on paper.
--
-- None of these tables is part of an import or a backup. Aliases name accounts
-- by id, so after an import they still find the accounts that kept their ids;
-- every read joins accounts, so those of accounts gone are never seen.

-- Other names an account goes by, such as a shortening written on paper.
-- Renaming an account keeps its old name here, and merging moves the names of
-- the account merged away to the one kept.
CREATE TABLE account_aliases (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  -- nameKey(alias) of shared/names.ts: letters and digits, lower case.
  alias_key TEXT NOT NULL,
  -- 'assistant', 'user', 'rename' or 'merge'.
  source TEXT NOT NULL,
  -- What the user said or chose that it comes from, for the assistant's own.
  basis TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX account_aliases_account ON account_aliases (account_id, alias_key);
CREATE INDEX account_aliases_key ON account_aliases (alias_key);

-- The assistant looks records up by invoice number, whatever the case. Like
-- every index on the tables an import replaces, its name ends in __a (see 0001).
CREATE INDEX records_invoice_no__a ON records (invoice_no COLLATE NOCASE);

-- Rules the assistant wrote down from what the user said, in plain words.
CREATE TABLE agent_notes (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  -- 'all', or the book it is about.
  scope TEXT NOT NULL DEFAULT 'all',
  -- What the user said or chose that it comes from.
  basis TEXT NOT NULL DEFAULT '',
  -- 'active', or 'retired' once it no longer holds; retired notes are not given to the assistant.
  status TEXT NOT NULL DEFAULT 'active',
  retired_reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- When a change list last named it as a rule it followed.
  used_at INTEGER
);

-- Every change to the notes and aliases, by the assistant or on the memory
-- page, so each can be undone. before and after are JSON rows, null when the
-- row did not exist.
CREATE TABLE agent_memory_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  -- 'assistant' or 'user'.
  actor TEXT NOT NULL,
  chat_id TEXT,
  tool_use_id TEXT,
  -- 'note' or 'alias'.
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  before TEXT,
  after TEXT,
  undone_at INTEGER
);

CREATE INDEX agent_memory_log_chat ON agent_memory_log (chat_id);

CREATE TABLE agent_chats (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- The system prompt, fixed when the chat starts: what the model sends back
  -- from its thinking stays valid only while everything before it is unchanged.
  system TEXT NOT NULL,
  -- The memory notes as the model last knew them; a change made outside the
  -- chat since then is told to it at its next turn.
  memory_told TEXT NOT NULL,
  -- Set while a turn runs: when it last made progress, and which request runs it.
  running_at INTEGER,
  running_token TEXT,
  -- While the model waits for an answer to its question: the results of the
  -- other tools it called in the same turn, JSON, sent along with the answer.
  waiting TEXT,
  -- What happened since the model's last turn, such as a change list being
  -- confirmed, told to it at its next turn: a JSON array of strings.
  notices TEXT NOT NULL DEFAULT '[]'
);

-- The conversation as sent to the model, in order. It is only ever added to.
CREATE TABLE agent_messages (
  chat_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  -- 'user', 'assistant' or 'system'.
  role TEXT NOT NULL,
  -- The message content, JSON, as the Messages API takes it.
  content TEXT NOT NULL,
  -- How the app shows it, JSON: which question a user message answers, or
  -- that it is the app's own and not shown.
  meta TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, seq)
) WITHOUT ROWID;

-- Photos sent in a chat. The photo itself is kept by the Files API, which the
-- model reads it from; here is a small copy for the app to show.
CREATE TABLE agent_images (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  -- When the Files API lets the photo go, epoch milliseconds.
  expires_at INTEGER NOT NULL,
  preview BLOB NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX agent_images_chat ON agent_images (chat_id);

-- Changes the assistant proposed, waiting for the user or done.
CREATE TABLE agent_change_lists (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  tool_use_id TEXT NOT NULL,
  -- 'pending', 'applying', 'applied' or 'cancelled'.
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  -- The checked changes, JSON: ChangeItem[] of shared/agent.ts.
  items TEXT NOT NULL,
  -- Rules and guesses the assistant followed, JSON string array, shown with the list.
  assumptions TEXT NOT NULL DEFAULT '[]',
  -- What became of each change once confirmed, JSON keyed by change id.
  results TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX agent_change_lists_chat ON agent_change_lists (chat_id);
