-- ============================================================================
-- Migration 049: Stage 3.0 Financial Management, Accounting & Revenue Control
-- Forward-only | PostgreSQL 18 / Aiven compatible
-- ============================================================================

-- 1. Extend existing expenses table to distinguish approved vs paid expenses
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_status VARCHAR(30) NOT NULL DEFAULT 'UNPAID';
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS department VARCHAR(60) NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS supplier_name VARCHAR(150) NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reference_code VARCHAR(80) NULL;

CREATE INDEX IF NOT EXISTS idx_exp_payment_status ON expenses (payment_status, status);

-- 2. Payment Reconciliation & Discrepancy Tracking (1 authoritative record per payment)
CREATE TABLE IF NOT EXISTS payment_reconciliations (
  id SERIAL PRIMARY KEY,
  payment_id INT NOT NULL UNIQUE REFERENCES payment_transactions(id) ON DELETE CASCADE,
  reconciliation_status VARCHAR(30) NOT NULL DEFAULT 'UNRECONCILED' CHECK (reconciliation_status IN ('UNRECONCILED', 'MATCHED', 'DISCREPANCY', 'RESOLVED')),
  provider_reference VARCHAR(120) NULL,
  expected_amount NUMERIC(12, 2) NULL,
  matched_amount NUMERIC(12, 2) NULL,
  discrepancy_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  discrepancy_reason TEXT NULL,
  resolution_notes TEXT NULL,
  reconciled_by_id INT NULL,
  reconciled_at TIMESTAMPTZ NULL,
  resolved_by_id INT NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_pr_status ON payment_reconciliations (reconciliation_status);

-- 3. Supplier Invoice Payments (tracks actual disbursements vs unpaid payables)
CREATE TABLE IF NOT EXISTS supplier_invoice_payments (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES procurement_supplier_invoices(id) ON DELETE RESTRICT,
  supplier_id INT NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  property_id INT NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(40) NOT NULL DEFAULT 'BANK_TRANSFER',
  payment_reference VARCHAR(120) NOT NULL UNIQUE,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  recorded_by_id INT NOT NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sip_invoice ON supplier_invoice_payments (invoice_id);
CREATE INDEX IF NOT EXISTS idx_sip_supplier ON supplier_invoice_payments (supplier_id);

-- 4. Financial Budgets & Auditable Revision History
CREATE TABLE IF NOT EXISTS financial_budgets (
  id SERIAL PRIMARY KEY,
  budget_code VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NULL REFERENCES properties(id) ON DELETE SET NULL,
  period_type VARCHAR(20) NOT NULL CHECK (period_type IN ('MONTHLY', 'QUARTERLY', 'ANNUAL')),
  fiscal_year INT NOT NULL,
  period_number INT NOT NULL DEFAULT 1,
  category VARCHAR(60) NOT NULL,
  allocated_amount NUMERIC(14, 2) NOT NULL CHECK (allocated_amount >= 0),
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
  notes TEXT NULL,
  rejection_reason TEXT NULL,
  created_by_id INT NOT NULL,
  approved_by_id INT NULL,
  approved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_fb_prop_year ON financial_budgets (property_id, fiscal_year, status);

CREATE TABLE IF NOT EXISTS financial_budget_revisions (
  id SERIAL PRIMARY KEY,
  budget_id INT NOT NULL REFERENCES financial_budgets(id) ON DELETE CASCADE,
  previous_amount NUMERIC(14, 2) NOT NULL,
  new_amount NUMERIC(14, 2) NOT NULL,
  reason TEXT NOT NULL,
  changed_by_id INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 5. Recurring Expense Configurations
CREATE TABLE IF NOT EXISTS expense_recurring_configs (
  id SERIAL PRIMARY KEY,
  property_id INT NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  category VARCHAR(60) NOT NULL,
  description TEXT NOT NULL,
  supplier_name VARCHAR(150) NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  frequency VARCHAR(20) NOT NULL DEFAULT 'MONTHLY' CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'ANNUAL')),
  next_run_date DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_id INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
