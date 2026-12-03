-- Stage 3.3 / Hardening: Auditable Employee Financial Attribution, Ownership History & Transfer Approvals

-- 1. Persistent Financial Attribution Allocations (supports 100% single owner or approved splits totaling 100%)
CREATE TABLE IF NOT EXISTS reservation_financial_attributions (
  id SERIAL PRIMARY KEY,
  reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  original_source VARCHAR(40) NOT NULL DEFAULT 'DIRECT',
  original_credited_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  original_credited_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  credited_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  credited_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  attribution_status VARCHAR(30) NOT NULL DEFAULT 'ATTRIBUTED'
    CHECK (attribution_status IN ('ATTRIBUTED', 'UNATTRIBUTED', 'SPLIT_ALLOCATED')),
  attribution_type VARCHAR(40) NOT NULL DEFAULT 'INITIAL',
  allocation_pct NUMERIC(5,2) NOT NULL DEFAULT 100.00
    CHECK (allocation_pct > 0 AND allocation_pct <= 100),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  effective_to TIMESTAMPTZ NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  provenance VARCHAR(120) NULL,
  notes TEXT NULL,
  created_by_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  approved_by_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_rfa_res_active ON reservation_financial_attributions (reservation_id, is_active);
CREATE INDEX IF NOT EXISTS idx_rfa_user_active ON reservation_financial_attributions (credited_user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_rfa_agent_active ON reservation_financial_attributions (credited_agent_id, is_active);

-- 2. Immutable Append-Only Attribution & Reassignment Event History
CREATE TABLE IF NOT EXISTS reservation_attribution_events (
  id SERIAL PRIMARY KEY,
  reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  event_type VARCHAR(50) NOT NULL CHECK (event_type IN (
    'INITIAL_ATTRIBUTION',
    'OPERATIONAL_REASSIGNMENT',
    'TRANSFER_REQUESTED',
    'TRANSFER_APPROVED',
    'TRANSFER_REJECTED',
    'CORRECTION_APPROVED',
    'SPLIT_ALLOCATION_APPROVED',
    'HISTORICAL_BACKFILL'
  )),
  original_source VARCHAR(40) NULL,
  previous_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  previous_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  new_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  new_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  operational_assignee_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  allocation_pct NUMERIC(5,2) NOT NULL DEFAULT 100.00,
  effective_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason TEXT NULL,
  explanation TEXT NULL,
  initiated_by_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  approved_by_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ NULL,
  audit_reference VARCHAR(120) NULL,
  metadata JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_initial_attribution_event
  ON reservation_attribution_events (reservation_id)
  WHERE event_type IN ('INITIAL_ATTRIBUTION', 'HISTORICAL_BACKFILL');

CREATE INDEX IF NOT EXISTS idx_rae_res_created ON reservation_attribution_events (reservation_id, created_at ASC);

-- 3. Controlled Financial-Credit Transfer / Correction / Split Requests (Separation of Duties enforced)
CREATE TABLE IF NOT EXISTS financial_attribution_transfer_requests (
  id SERIAL PRIMARY KEY,
  request_code VARCHAR(40) NOT NULL UNIQUE,
  reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  request_type VARCHAR(40) NOT NULL DEFAULT 'TRANSFER'
    CHECK (request_type IN ('TRANSFER', 'CORRECTION', 'SPLIT_ALLOCATION')),
  current_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  current_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  proposed_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  proposed_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  proposed_allocations JSONB NULL,
  allocation_pct NUMERIC(5,2) NOT NULL DEFAULT 100.00
    CHECK (allocation_pct > 0 AND allocation_pct <= 100),
  effective_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason TEXT NOT NULL,
  supporting_explanation TEXT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by_id INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_by_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  review_notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_transfer_sod CHECK (reviewed_by_id IS NULL OR reviewed_by_id <> requested_by_id)
);

CREATE INDEX IF NOT EXISTS idx_fatr_status ON financial_attribution_transfer_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fatr_res ON financial_attribution_transfer_requests (reservation_id);

-- 4. Safe, Idempotent Historical Backfill
-- Rules:
--   1. Agent-originated (r.agent_id IS NOT NULL) -> attributed to agent & linked agent user.
--   2. Employee-created (r.created_by IS NOT NULL) -> attributed to created_by user.
--   3. Otherwise (including public ONLINE bookings or NULL created_by/agent_id) -> explicitly UNATTRIBUTED.
--   NEVER infer financial credit from operational assigned_staff_id alone.
INSERT INTO reservation_financial_attributions (
  reservation_id,
  original_source,
  original_credited_user_id,
  original_credited_agent_id,
  credited_user_id,
  credited_agent_id,
  attribution_status,
  attribution_type,
  allocation_pct,
  effective_from,
  is_active,
  provenance,
  notes
)
SELECT
  r.id,
  COALESCE(r.source, 'DIRECT'),
  CASE
    WHEN r.agent_id IS NOT NULL THEN (SELECT u.id FROM users u WHERE u.agent_id = r.agent_id ORDER BY u.id LIMIT 1)
    WHEN r.created_by IS NOT NULL THEN r.created_by
    ELSE NULL
  END,
  r.agent_id,
  CASE
    WHEN r.agent_id IS NOT NULL THEN (SELECT u.id FROM users u WHERE u.agent_id = r.agent_id ORDER BY u.id LIMIT 1)
    WHEN r.created_by IS NOT NULL THEN r.created_by
    ELSE NULL
  END,
  r.agent_id,
  CASE
    WHEN r.agent_id IS NOT NULL OR r.created_by IS NOT NULL THEN 'ATTRIBUTED'
    ELSE 'UNATTRIBUTED'
  END,
  CASE
    WHEN r.agent_id IS NOT NULL THEN 'AGENT_ORIGINATED'
    WHEN r.created_by IS NOT NULL THEN 'STAFF_GENERATED'
    ELSE 'BACKFILL_UNATTRIBUTED'
  END,
  100.00,
  COALESCE(r.created_at, CURRENT_TIMESTAMP),
  TRUE,
  CASE
    WHEN r.agent_id IS NOT NULL THEN 'BACKFILL_AGENT_ID'
    WHEN r.created_by IS NOT NULL THEN 'BACKFILL_CREATED_BY'
    ELSE 'BACKFILL_NO_RELIABLE_SOURCE'
  END,
  CASE
    WHEN r.agent_id IS NOT NULL THEN 'Backfilled from reliable agent_id on historical reservation.'
    WHEN r.created_by IS NOT NULL THEN 'Backfilled from reliable created_by on historical reservation.'
    ELSE 'No reliable originator recorded; preserved as unattributed (assigned_staff_id not used as financial proof).'
  END
FROM reservations r
WHERE NOT EXISTS (
  SELECT 1 FROM reservation_financial_attributions rfa WHERE rfa.reservation_id = r.id
);

INSERT INTO reservation_attribution_events (
  reservation_id,
  event_type,
  original_source,
  new_user_id,
  new_agent_id,
  operational_assignee_id,
  allocation_pct,
  effective_at,
  reason,
  explanation,
  audit_reference
)
SELECT
  r.id,
  'HISTORICAL_BACKFILL',
  COALESCE(r.source, 'DIRECT'),
  rfa.credited_user_id,
  rfa.credited_agent_id,
  r.assigned_staff_id,
  rfa.allocation_pct,
  rfa.effective_from,
  rfa.provenance,
  rfa.notes,
  'MIGRATION_052_BACKFILL'
FROM reservations r
JOIN reservation_financial_attributions rfa ON rfa.reservation_id = r.id AND rfa.is_active = TRUE
ON CONFLICT DO NOTHING;
