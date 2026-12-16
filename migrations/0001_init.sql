-- Suppliers and their ledger records. Amounts are integer cents; dates are
-- calendar days as 'YYYY-MM-DD' text; timestamps are epoch milliseconds.

CREATE TABLE suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX suppliers_name_unique ON suppliers (name COLLATE NOCASE);

CREATE TABLE records (
  id TEXT PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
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

CREATE INDEX records_supplier_idx ON records (supplier_id, invoice_date);
