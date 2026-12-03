-- ============================================================================
-- Migration 051: Stage 3.2 Financial Close, Tax Compliance & Property Images
-- Forward-only | PostgreSQL 18 / Aiven compatible
-- ============================================================================

-- 1. Extend accounting_periods for pre-close validation & close approval
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS pre_close_checked_at TIMESTAMPTZ NULL;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS pre_close_passed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS close_approved_by_id INT NULL;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS close_approved_at TIMESTAMPTZ NULL;
ALTER TABLE accounting_periods ADD COLUMN IF NOT EXISTS close_notes TEXT NULL;

CREATE TABLE IF NOT EXISTS period_close_checklists (
  id SERIAL PRIMARY KEY,
  period_id INT NOT NULL REFERENCES accounting_periods(id) ON DELETE CASCADE,
  unposted_journals_count INT NOT NULL DEFAULT 0,
  open_exceptions_count INT NOT NULL DEFAULT 0,
  unreconciled_subledgers_count INT NOT NULL DEFAULT 0,
  opening_balances_ok BOOLEAN NOT NULL DEFAULT FALSE,
  trial_balance_ok BOOLEAN NOT NULL DEFAULT FALSE,
  passed BOOLEAN NOT NULL DEFAULT FALSE,
  checked_by_id INT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notes TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_pcc_period ON period_close_checklists (period_id, checked_at DESC);

-- 2. Configurable Tax Categories & Rates (inactive until enabled by ADMIN)
CREATE TABLE IF NOT EXISTS tax_configurations (
  id SERIAL PRIMARY KEY,
  tax_code VARCHAR(40) NOT NULL UNIQUE,
  tax_name VARCHAR(120) NOT NULL,
  tax_type VARCHAR(40) NOT NULL CHECK (tax_type IN ('VAT', 'WHT', 'OCCUPANCY_TAX', 'OTHER')),
  rate_pct NUMERIC(6, 3) NOT NULL CHECK (rate_pct >= 0 AND rate_pct <= 100),
  applies_to VARCHAR(40) NOT NULL DEFAULT 'ACCOMMODATION' CHECK (applies_to IN ('ACCOMMODATION', 'EXPENSES', 'SUPPLIER_INVOICES', 'ALL')),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  liability_account_id INT NULL REFERENCES chart_of_accounts(id) ON DELETE SET NULL,
  created_by_id INT NULL,
  updated_by_id INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO tax_configurations (tax_code, tax_name, tax_type, rate_pct, applies_to, is_active) VALUES
  ('VAT_NG', 'Value Added Tax (Nigeria)', 'VAT', 7.500, 'ACCOMMODATION', FALSE),
  ('WHT_NG', 'Withholding Tax (Services & Suppliers)', 'WHT', 5.000, 'SUPPLIER_INVOICES', FALSE),
  ('OCCUPANCY_TAX', 'State Hospitality / Occupancy Consumption Tax', 'OCCUPANCY_TAX', 5.000, 'ACCOMMODATION', FALSE)
ON CONFLICT (tax_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS tax_configuration_audit_logs (
  id SERIAL PRIMARY KEY,
  tax_config_id INT NOT NULL REFERENCES tax_configurations(id) ON DELETE CASCADE,
  action VARCHAR(40) NOT NULL,
  previous_values JSONB NULL,
  new_values JSONB NULL,
  actor_id INT NOT NULL,
  actor_role VARCHAR(40) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Public Property Hero Selection & Media Captions
ALTER TABLE properties ADD COLUMN IF NOT EXISTS is_featured_hero BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS caption TEXT NULL;

-- Ensure each property with published media has one primary image if none is currently marked primary
UPDATE media_assets m
SET is_primary = TRUE
WHERE m.id IN (
  SELECT DISTINCT ON (entity_id) id
  FROM media_assets
  WHERE entity_type = 'PROPERTY' AND is_published = TRUE
    AND entity_id NOT IN (SELECT entity_id FROM media_assets WHERE entity_type = 'PROPERTY' AND is_primary = TRUE)
  ORDER BY entity_id, display_order ASC, id ASC
);
