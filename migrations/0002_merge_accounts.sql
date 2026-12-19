-- Merging two accounts of a book moves every record of one into the other.
-- Records otherwise never change account. A merge names the two accounts in
-- meta while it moves the records, in the same transaction, and clears them
-- after; it moves their totals itself, in a few statements whatever the
-- number of records, so the per-record triggers leave a move alone.

ALTER TABLE meta ADD COLUMN merge_from TEXT;
ALTER TABLE meta ADD COLUMN merge_into TEXT;

DROP TRIGGER records_keep_account;

CREATE TRIGGER records_keep_account BEFORE UPDATE OF account_id, book ON records
WHEN NEW.book IS NOT OLD.book OR (NEW.account_id IS NOT OLD.account_id AND NOT EXISTS (
  SELECT 1 FROM meta WHERE id = 1 AND merge_from = OLD.account_id AND merge_into = NEW.account_id)) BEGIN
  SELECT RAISE(ABORT, 'A record cannot move to another account.');
END;

DROP TRIGGER records_after_update;

-- Any edit, the remark included, moves the revision.
CREATE TRIGGER records_after_update AFTER UPDATE ON records
WHEN NEW.account_id IS OLD.account_id BEGIN
  UPDATE meta SET revision = max(revision + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1;
  UPDATE accounts SET revision = (SELECT revision FROM meta WHERE id = 1) WHERE id = NEW.account_id;
END;
