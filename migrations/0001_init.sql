-- Accounts and their ledger records, kept in books: suppliers, customers and
-- government customers. Amounts are integer cents; dates are calendar days as
-- 'YYYY-MM-DD' text; timestamps are epoch milliseconds.
--
-- Totals live in summary tables that triggers keep current, so lists, the
-- overview and statistics never scan the records table:
--   accounts        per-account counts, unpaid totals and all-time totals
--   account_months  per account and calendar month ('YYYY-MM')
--   months          per book and calendar month
-- Invoice totals are by invoice date and cheque totals by cheque date; a
-- record without that date is not in them. A record is pending when it has no
-- cheque date and has an amount or an invoice number.
--
-- An account never changes book and a record never changes account, so
-- records and month rows carry their account's book for indexes to use.
--
-- A full import loads a fresh copy of every table built from the definitions
-- stored here, then swaps it in. Index names therefore end in __a or __b, and
-- the copy uses the other suffix: a later migration that drops an index must
-- drop both names. Triggers keep fixed names; the swap recreates them.

CREATE TABLE meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- Moves on every change. It is the time of the change in epoch milliseconds,
  -- or one more than the last value, so a value is never handed out twice, even
  -- after a Time Travel restore takes the database back.
  revision INTEGER NOT NULL DEFAULT 0,
  -- The import being staged, if one is under way: its id, the book it replaces
  -- (null for every book), the number of the last chunk applied, the request
  -- that applied it, and the highest staged record rowid before that chunk.
  import_id TEXT,
  import_book TEXT,
  import_seq INTEGER NOT NULL DEFAULT 0,
  import_token TEXT,
  import_mark INTEGER NOT NULL DEFAULT 0
);

INSERT INTO meta (id) VALUES (1);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  book TEXT NOT NULL CHECK (book IN ('supplier', 'customer', 'government')),
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- meta.revision at this account's last change, its records included.
  revision INTEGER NOT NULL DEFAULT 0,
  record_count INTEGER NOT NULL DEFAULT 0,
  pending_count INTEGER NOT NULL DEFAULT 0,
  pending_amount INTEGER NOT NULL DEFAULT 0,
  oldest_pending TEXT,
  invoiced INTEGER NOT NULL DEFAULT 0,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  cheque_count INTEGER NOT NULL DEFAULT 0
);

-- Names are unique within a book, ignoring case.
CREATE UNIQUE INDEX accounts_name__a ON accounts (book, name COLLATE NOCASE);

CREATE TABLE records (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  book TEXT NOT NULL,
  invoice_date TEXT,
  invoice_no TEXT NOT NULL DEFAULT '',
  invoice_amount INTEGER NOT NULL DEFAULT 0,
  cheque_date TEXT,
  cheque_no TEXT NOT NULL DEFAULT '',
  cheque_amount INTEGER NOT NULL DEFAULT 0,
  remark TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX records_account__a ON records (account_id, invoice_date);
CREATE INDEX records_invoice_date__a ON records (book, invoice_date, created_at);
-- Queries must repeat this condition word for word for SQLite to use the index.
CREATE INDEX records_pending__a ON records (account_id, invoice_date)
  WHERE cheque_date IS NULL AND (invoice_amount <> 0 OR trim(invoice_no) <> '');

CREATE TABLE account_months (
  account_id TEXT NOT NULL,
  month TEXT NOT NULL,
  book TEXT NOT NULL,
  invoiced INTEGER NOT NULL DEFAULT 0,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  cheque_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, month)
) WITHOUT ROWID;

CREATE INDEX account_months_month__a ON account_months (book, month);

CREATE TABLE months (
  book TEXT NOT NULL,
  month TEXT NOT NULL,
  invoiced INTEGER NOT NULL DEFAULT 0,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  cheque_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (book, month)
) WITHOUT ROWID;

-- Accounts

CREATE TRIGGER accounts_after_insert AFTER INSERT ON accounts BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  UPDATE accounts SET revision = (SELECT revision FROM meta WHERE id = 1) WHERE id = NEW.id;
END;

CREATE TRIGGER accounts_after_rename AFTER UPDATE OF name ON accounts BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  UPDATE accounts SET revision = (SELECT revision FROM meta WHERE id = 1) WHERE id = NEW.id;
END;

CREATE TRIGGER accounts_keep_book BEFORE UPDATE OF book ON accounts
WHEN NEW.book IS NOT OLD.book BEGIN
  SELECT RAISE(ABORT, 'An account cannot move to another book.');
END;

-- Takes the account's months out of the totals in one step, then drops its
-- records; their own delete trigger skips them, as the account is gone. One
-- statement, a few rows written per record, however many there are.
CREATE TRIGGER accounts_after_delete AFTER DELETE ON accounts BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  UPDATE months SET
    invoiced = invoiced - (SELECT invoiced FROM account_months WHERE account_id = OLD.id AND month = months.month),
    invoice_count = invoice_count - (SELECT invoice_count FROM account_months WHERE account_id = OLD.id AND month = months.month),
    paid = paid - (SELECT paid FROM account_months WHERE account_id = OLD.id AND month = months.month),
    cheque_count = cheque_count - (SELECT cheque_count FROM account_months WHERE account_id = OLD.id AND month = months.month)
  WHERE book = OLD.book AND month IN (SELECT month FROM account_months WHERE account_id = OLD.id);
  DELETE FROM months WHERE book = OLD.book AND invoice_count = 0 AND cheque_count = 0
    AND month IN (SELECT month FROM account_months WHERE account_id = OLD.id);
  DELETE FROM account_months WHERE account_id = OLD.id;
  DELETE FROM records WHERE account_id = OLD.id;
END;

-- Records

CREATE TRIGGER records_keep_account BEFORE UPDATE OF account_id, book ON records
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.book IS NOT OLD.book BEGIN
  SELECT RAISE(ABORT, 'A record cannot move to another account.');
END;

-- A record counts once its account exists. Writes only add records to
-- accounts that exist; a single-book import adds its records first, with
-- their totals already worked out, and then their accounts.
CREATE TRIGGER records_after_insert AFTER INSERT ON records
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id) BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  INSERT INTO account_months (account_id, month, book, invoiced, invoice_count)
    SELECT NEW.account_id, substr(NEW.invoice_date, 1, 7), NEW.book, NEW.invoice_amount, 1 WHERE NEW.invoice_date IS NOT NULL
    ON CONFLICT (account_id, month) DO UPDATE SET invoiced = invoiced + excluded.invoiced, invoice_count = invoice_count + 1;
  INSERT INTO account_months (account_id, month, book, paid, cheque_count)
    SELECT NEW.account_id, substr(NEW.cheque_date, 1, 7), NEW.book, NEW.cheque_amount, 1 WHERE NEW.cheque_date IS NOT NULL
    ON CONFLICT (account_id, month) DO UPDATE SET paid = paid + excluded.paid, cheque_count = cheque_count + 1;
  INSERT INTO months (book, month, invoiced, invoice_count)
    SELECT NEW.book, substr(NEW.invoice_date, 1, 7), NEW.invoice_amount, 1 WHERE NEW.invoice_date IS NOT NULL
    ON CONFLICT (book, month) DO UPDATE SET invoiced = invoiced + excluded.invoiced, invoice_count = invoice_count + 1;
  INSERT INTO months (book, month, paid, cheque_count)
    SELECT NEW.book, substr(NEW.cheque_date, 1, 7), NEW.cheque_amount, 1 WHERE NEW.cheque_date IS NOT NULL
    ON CONFLICT (book, month) DO UPDATE SET paid = paid + excluded.paid, cheque_count = cheque_count + 1;
  UPDATE accounts SET
    revision = (SELECT revision FROM meta WHERE id = 1),
    record_count = record_count + 1,
    invoiced = invoiced + CASE WHEN NEW.invoice_date IS NULL THEN 0 ELSE NEW.invoice_amount END,
    invoice_count = invoice_count + (NEW.invoice_date IS NOT NULL),
    paid = paid + CASE WHEN NEW.cheque_date IS NULL THEN 0 ELSE NEW.cheque_amount END,
    cheque_count = cheque_count + (NEW.cheque_date IS NOT NULL),
    pending_count = pending_count + (NEW.cheque_date IS NULL AND (NEW.invoice_amount <> 0 OR trim(NEW.invoice_no) <> '')),
    pending_amount = pending_amount + CASE WHEN NEW.cheque_date IS NULL AND (NEW.invoice_amount <> 0 OR trim(NEW.invoice_no) <> '') THEN NEW.invoice_amount ELSE 0 END,
    oldest_pending = CASE WHEN NEW.cheque_date IS NULL AND (NEW.invoice_amount <> 0 OR trim(NEW.invoice_no) <> '') AND NEW.invoice_date IS NOT NULL
      AND (oldest_pending IS NULL OR NEW.invoice_date < oldest_pending) THEN NEW.invoice_date
      ELSE oldest_pending END
  WHERE id = NEW.account_id;
END;

CREATE TRIGGER records_after_delete AFTER DELETE ON records
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  UPDATE account_months SET invoiced = invoiced - OLD.invoice_amount, invoice_count = invoice_count - 1
    WHERE account_id = OLD.account_id AND month = substr(OLD.invoice_date, 1, 7);
  UPDATE account_months SET paid = paid - OLD.cheque_amount, cheque_count = cheque_count - 1
    WHERE account_id = OLD.account_id AND month = substr(OLD.cheque_date, 1, 7);
  DELETE FROM account_months WHERE account_id = OLD.account_id
    AND month IN (substr(OLD.invoice_date, 1, 7), substr(OLD.cheque_date, 1, 7))
    AND invoice_count = 0 AND cheque_count = 0;
  UPDATE months SET invoiced = invoiced - OLD.invoice_amount, invoice_count = invoice_count - 1
    WHERE book = OLD.book AND month = substr(OLD.invoice_date, 1, 7);
  UPDATE months SET paid = paid - OLD.cheque_amount, cheque_count = cheque_count - 1
    WHERE book = OLD.book AND month = substr(OLD.cheque_date, 1, 7);
  DELETE FROM months WHERE book = OLD.book AND month IN (substr(OLD.invoice_date, 1, 7), substr(OLD.cheque_date, 1, 7))
    AND invoice_count = 0 AND cheque_count = 0;
  UPDATE accounts SET
    revision = (SELECT revision FROM meta WHERE id = 1),
    record_count = record_count - 1,
    invoiced = invoiced - CASE WHEN OLD.invoice_date IS NULL THEN 0 ELSE OLD.invoice_amount END,
    invoice_count = invoice_count - (OLD.invoice_date IS NOT NULL),
    paid = paid - CASE WHEN OLD.cheque_date IS NULL THEN 0 ELSE OLD.cheque_amount END,
    cheque_count = cheque_count - (OLD.cheque_date IS NOT NULL),
    pending_count = pending_count - (OLD.cheque_date IS NULL AND (OLD.invoice_amount <> 0 OR trim(OLD.invoice_no) <> '')),
    pending_amount = pending_amount - CASE WHEN OLD.cheque_date IS NULL AND (OLD.invoice_amount <> 0 OR trim(OLD.invoice_no) <> '') THEN OLD.invoice_amount ELSE 0 END,
    oldest_pending = CASE WHEN OLD.cheque_date IS NULL AND (OLD.invoice_amount <> 0 OR trim(OLD.invoice_no) <> '') AND OLD.invoice_date = oldest_pending
      THEN (SELECT invoice_date FROM records WHERE account_id = OLD.account_id AND cheque_date IS NULL AND (invoice_amount <> 0 OR trim(invoice_no) <> '') AND invoice_date IS NOT NULL ORDER BY invoice_date LIMIT 1)
      ELSE oldest_pending END
  WHERE id = OLD.account_id;
END;

-- Any edit, the remark included, moves the revision.
CREATE TRIGGER records_after_update AFTER UPDATE ON records BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  UPDATE accounts SET revision = (SELECT revision FROM meta WHERE id = 1) WHERE id = NEW.account_id;
END;

-- Only edits to dates, amounts or the invoice number change totals.
CREATE TRIGGER records_after_update_totals AFTER UPDATE OF invoice_date, invoice_no, invoice_amount, cheque_date, cheque_amount ON records
WHEN OLD.invoice_date IS NOT NEW.invoice_date OR OLD.invoice_no IS NOT NEW.invoice_no OR OLD.invoice_amount IS NOT NEW.invoice_amount
  OR OLD.cheque_date IS NOT NEW.cheque_date OR OLD.cheque_amount IS NOT NEW.cheque_amount BEGIN
  UPDATE account_months SET invoiced = invoiced - OLD.invoice_amount, invoice_count = invoice_count - 1
    WHERE account_id = OLD.account_id AND month = substr(OLD.invoice_date, 1, 7);
  UPDATE account_months SET paid = paid - OLD.cheque_amount, cheque_count = cheque_count - 1
    WHERE account_id = OLD.account_id AND month = substr(OLD.cheque_date, 1, 7);
  UPDATE months SET invoiced = invoiced - OLD.invoice_amount, invoice_count = invoice_count - 1
    WHERE book = OLD.book AND month = substr(OLD.invoice_date, 1, 7);
  UPDATE months SET paid = paid - OLD.cheque_amount, cheque_count = cheque_count - 1
    WHERE book = OLD.book AND month = substr(OLD.cheque_date, 1, 7);
  INSERT INTO account_months (account_id, month, book, invoiced, invoice_count)
    SELECT NEW.account_id, substr(NEW.invoice_date, 1, 7), NEW.book, NEW.invoice_amount, 1 WHERE NEW.invoice_date IS NOT NULL
    ON CONFLICT (account_id, month) DO UPDATE SET invoiced = invoiced + excluded.invoiced, invoice_count = invoice_count + 1;
  INSERT INTO account_months (account_id, month, book, paid, cheque_count)
    SELECT NEW.account_id, substr(NEW.cheque_date, 1, 7), NEW.book, NEW.cheque_amount, 1 WHERE NEW.cheque_date IS NOT NULL
    ON CONFLICT (account_id, month) DO UPDATE SET paid = paid + excluded.paid, cheque_count = cheque_count + 1;
  INSERT INTO months (book, month, invoiced, invoice_count)
    SELECT NEW.book, substr(NEW.invoice_date, 1, 7), NEW.invoice_amount, 1 WHERE NEW.invoice_date IS NOT NULL
    ON CONFLICT (book, month) DO UPDATE SET invoiced = invoiced + excluded.invoiced, invoice_count = invoice_count + 1;
  INSERT INTO months (book, month, paid, cheque_count)
    SELECT NEW.book, substr(NEW.cheque_date, 1, 7), NEW.cheque_amount, 1 WHERE NEW.cheque_date IS NOT NULL
    ON CONFLICT (book, month) DO UPDATE SET paid = paid + excluded.paid, cheque_count = cheque_count + 1;
  DELETE FROM account_months WHERE account_id = OLD.account_id
    AND month IN (substr(OLD.invoice_date, 1, 7), substr(OLD.cheque_date, 1, 7))
    AND invoice_count = 0 AND cheque_count = 0;
  DELETE FROM months WHERE book = OLD.book AND month IN (substr(OLD.invoice_date, 1, 7), substr(OLD.cheque_date, 1, 7))
    AND invoice_count = 0 AND cheque_count = 0;
  UPDATE accounts SET
    invoiced = invoiced - CASE WHEN OLD.invoice_date IS NULL THEN 0 ELSE OLD.invoice_amount END
      + CASE WHEN NEW.invoice_date IS NULL THEN 0 ELSE NEW.invoice_amount END,
    invoice_count = invoice_count - (OLD.invoice_date IS NOT NULL) + (NEW.invoice_date IS NOT NULL),
    paid = paid - CASE WHEN OLD.cheque_date IS NULL THEN 0 ELSE OLD.cheque_amount END
      + CASE WHEN NEW.cheque_date IS NULL THEN 0 ELSE NEW.cheque_amount END,
    cheque_count = cheque_count - (OLD.cheque_date IS NOT NULL) + (NEW.cheque_date IS NOT NULL),
    pending_count = pending_count
      - (OLD.cheque_date IS NULL AND (OLD.invoice_amount <> 0 OR trim(OLD.invoice_no) <> ''))
      + (NEW.cheque_date IS NULL AND (NEW.invoice_amount <> 0 OR trim(NEW.invoice_no) <> '')),
    pending_amount = pending_amount
      - CASE WHEN OLD.cheque_date IS NULL AND (OLD.invoice_amount <> 0 OR trim(OLD.invoice_no) <> '') THEN OLD.invoice_amount ELSE 0 END
      + CASE WHEN NEW.cheque_date IS NULL AND (NEW.invoice_amount <> 0 OR trim(NEW.invoice_no) <> '') THEN NEW.invoice_amount ELSE 0 END,
    oldest_pending = CASE
      WHEN OLD.cheque_date IS NULL AND (OLD.invoice_amount <> 0 OR trim(OLD.invoice_no) <> '') AND OLD.invoice_date = oldest_pending
        THEN (SELECT invoice_date FROM records WHERE account_id = NEW.account_id AND cheque_date IS NULL AND (invoice_amount <> 0 OR trim(invoice_no) <> '') AND invoice_date IS NOT NULL ORDER BY invoice_date LIMIT 1)
      WHEN NEW.cheque_date IS NULL AND (NEW.invoice_amount <> 0 OR trim(NEW.invoice_no) <> '') AND NEW.invoice_date IS NOT NULL
        AND (oldest_pending IS NULL OR NEW.invoice_date < oldest_pending) THEN NEW.invoice_date
      ELSE oldest_pending END
  WHERE id = NEW.account_id;
END;
