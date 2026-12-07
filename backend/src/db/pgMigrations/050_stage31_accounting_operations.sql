-- ============================================================================
-- Migration 050: Stage 3.1 Accounting Operations, Subledger & Historical Recon
-- Forward-only | PostgreSQL 18 / Aiven compatible
-- ============================================================================

-- 1. Ensure Inventory, Opening Balance & Refund Liability COA accounts + mappings exist
-- Earlier chart-of-accounts seed rows use explicit IDs. Advance the serial sequence
-- before inserting rows without IDs so a clean migration does not reuse ID 1.
SELECT setval(
  pg_get_serial_sequence('chart_of_accounts', 'id'),
  COALESCE((SELECT MAX(id) FROM chart_of_accounts), 1),
  EXISTS (SELECT 1 FROM chart_of_accounts)
);

INSERT INTO chart_of_accounts (account_code, account_name, account_type, account_subtype, normal_balance, is_posting_allowed, is_active)
VALUES
  ('1300', 'Inventory & Consumables Asset', 'ASSET', 'CURRENT_ASSET', 'DEBIT', TRUE, TRUE),
  ('2040', 'Guest Refund Liability', 'LIABILITY', 'CURRENT_LIABILITY', 'CREDIT', TRUE, TRUE),
  ('3200', 'Opening Balance Equity / Clearing', 'EQUITY', 'OPENING_EQUITY', 'CREDIT', TRUE, TRUE),
  ('5100', 'Inventory & Supplies Consumption', 'EXPENSE', 'OPERATING_EXPENSE', 'DEBIT', TRUE, TRUE)
ON CONFLICT (account_code) DO NOTHING;

INSERT INTO accounting_account_mappings (mapping_key, event_type, description, account_id, is_active)
SELECT 'INVENTORY_ASSET', 'INVENTORY', 'Inventory asset balance account', id, TRUE FROM chart_of_accounts WHERE account_code = '1300'
ON CONFLICT (mapping_key) DO NOTHING;

INSERT INTO accounting_account_mappings (mapping_key, event_type, description, account_id, is_active)
SELECT 'GUEST_REFUND_LIABILITY', 'REFUND', 'Pending guest refund liability account', id, TRUE FROM chart_of_accounts WHERE account_code = '2040'
ON CONFLICT (mapping_key) DO NOTHING;

INSERT INTO accounting_account_mappings (mapping_key, event_type, description, account_id, is_active)
SELECT 'OPENING_BALANCE_CLEARING', 'OPENING_BALANCE', 'Controlled opening balance equity clearing account', id, TRUE FROM chart_of_accounts WHERE account_code = '3200'
ON CONFLICT (mapping_key) DO NOTHING;

INSERT INTO accounting_account_mappings (mapping_key, event_type, description, account_id, is_active)
SELECT 'INVENTORY_CONSUMPTION', 'INVENTORY', 'Inventory consumption expense account', id, TRUE FROM chart_of_accounts WHERE account_code = '5100'
ON CONFLICT (mapping_key) DO NOTHING;

-- 2. Controlled Opening Balance Exercises
CREATE TABLE IF NOT EXISTS opening_balance_exercises (
  id SERIAL PRIMARY KEY,
  exercise_code VARCHAR(40) NOT NULL UNIQUE,
  period_id INT NOT NULL REFERENCES accounting_periods(id) ON DELETE RESTRICT,
  property_id INT NULL REFERENCES properties(id) ON DELETE SET NULL,
  status VARCHAR(25) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'POSTED')),
  total_debit NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_credit NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  is_balanced BOOLEAN NOT NULL DEFAULT FALSE,
  supporting_doc_note TEXT NOT NULL,
  rejection_reason TEXT NULL,
  journal_entry_id INT NULL REFERENCES journal_entries(id) ON DELETE SET NULL,
  created_by_id INT NOT NULL,
  submitted_by_id INT NULL,
  submitted_at TIMESTAMPTZ NULL,
  approved_by_id INT NULL,
  approved_at TIMESTAMPTZ NULL,
  posted_by_id INT NULL,
  posted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS opening_balance_lines (
  id SERIAL PRIMARY KEY,
  exercise_id INT NOT NULL REFERENCES opening_balance_exercises(id) ON DELETE CASCADE,
  account_id INT NOT NULL REFERENCES chart_of_accounts(id) ON DELETE RESTRICT,
  debit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
  credit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
  note TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_obl_exercise ON opening_balance_lines (exercise_id);

-- 3. Historical Transaction Reconciliation Items
CREATE TABLE IF NOT EXISTS historical_reconciliation_items (
  id SERIAL PRIMARY KEY,
  source_type VARCHAR(40) NOT NULL,
  source_id INT NOT NULL,
  source_reference VARCHAR(120) NULL,
  property_id INT NULL,
  transaction_date DATE NULL,
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  classification VARCHAR(45) NOT NULL CHECK (classification IN (
    'ELIGIBLE_FOR_POSTING', 'PENDING_EXCLUDED', 'CANCELLED_EXCLUDED',
    'UNSUPPORTED_REQUIRES_REVIEW', 'DUPLICATE_EXCLUDED', 'CLOSED_PERIOD_EXCEPTION', 'ALREADY_POSTED'
  )),
  evidence_summary TEXT NOT NULL,
  proposed_journal_json JSONB NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'POSTED', 'EXCLUDED')),
  journal_entry_id INT NULL REFERENCES journal_entries(id) ON DELETE SET NULL,
  reviewed_by_id INT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  review_notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (source_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_hri_status ON historical_reconciliation_items (classification, status);

-- 4. Subledger vs GL Reconciliation Runs
CREATE TABLE IF NOT EXISTS subledger_reconciliation_runs (
  id SERIAL PRIMARY KEY,
  run_code VARCHAR(40) NOT NULL,
  domain VARCHAR(40) NOT NULL,
  property_id INT NULL,
  source_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  ledger_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  difference NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  unmatched_count INT NOT NULL DEFAULT 0,
  missing_postings_count INT NOT NULL DEFAULT 0,
  status VARCHAR(25) NOT NULL CHECK (status IN ('MATCHED', 'DISCREPANCY')),
  details_json JSONB NULL,
  reconciled_by_id INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_srr_domain ON subledger_reconciliation_runs (domain, created_at DESC);
