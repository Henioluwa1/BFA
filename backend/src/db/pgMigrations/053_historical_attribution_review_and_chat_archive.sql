-- Migration 053: Historical Attribution Review Workflow, Chat Archive/Forward, and Notification Audience Scope

-- 1. Historical Attribution Reviews (one active review lifecycle per unattributed reservation)
CREATE TABLE IF NOT EXISTS historical_attribution_reviews (
  id SERIAL PRIMARY KEY,
  review_code VARCHAR(40) NOT NULL UNIQUE,
  reservation_id INT NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE CASCADE,
  review_status VARCHAR(40) NOT NULL DEFAULT 'UNREVIEWED'
    CHECK (review_status IN (
      'UNREVIEWED',
      'UNDER_REVIEW',
      'SUBMITTED_FOR_APPROVAL',
      'APPROVED',
      'REJECTED',
      'RETURNED_FOR_MORE_EVIDENCE',
      'CLOSED_UNATTRIBUTED'
    )),
  investigator_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  proposed_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  proposed_agent_id INT NULL REFERENCES agents(id) ON DELETE SET NULL,
  proposed_attribution_type VARCHAR(40) NULL,
  proposed_allocation_pct NUMERIC(5,2) NOT NULL DEFAULT 100.00
    CHECK (proposed_allocation_pct > 0 AND proposed_allocation_pct <= 100),
  proposed_effective_at TIMESTAMPTZ NULL,
  supporting_evidence_types JSONB NULL,
  justification TEXT NULL,
  limitations_and_conflicts TEXT NULL,
  submitted_at TIMESTAMPTZ NULL,
  approver_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  decision_at TIMESTAMPTZ NULL,
  decision_notes TEXT NULL,
  approved_attribution_id INT NULL REFERENCES reservation_financial_attributions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_hist_review_sod CHECK (approver_id IS NULL OR investigator_id IS NULL OR approver_id <> investigator_id)
);

CREATE INDEX IF NOT EXISTS idx_har_status ON historical_attribution_reviews (review_status, updated_at DESC);

-- 2. Immutable Review Transition History
CREATE TABLE IF NOT EXISTS historical_attribution_review_events (
  id SERIAL PRIMARY KEY,
  review_id INT NOT NULL REFERENCES historical_attribution_reviews(id) ON DELETE CASCADE,
  reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  from_status VARCHAR(40) NULL,
  to_status VARCHAR(40) NOT NULL,
  actor_id INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  notes TEXT NULL,
  evidence_snapshot JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_hare_review ON historical_attribution_review_events (review_id, created_at ASC);

-- 3. Idempotent Queue Seeding for all currently UNATTRIBUTED reservations (preserves existing 052 attribution state)
INSERT INTO historical_attribution_reviews (review_code, reservation_id, review_status)
SELECT
  'REV-' || LPAD(r.id::text, 5, '0'),
  r.id,
  'UNREVIEWED'
FROM reservation_financial_attributions rfa
JOIN reservations r ON r.id = rfa.reservation_id
WHERE rfa.is_active = TRUE
  AND rfa.attribution_status = 'UNATTRIBUTED'
ON CONFLICT (reservation_id) DO NOTHING;

-- 4. Chat Archive (per participant) & Forwarded Message Reference
ALTER TABLE chat_thread_participants
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE chat_thread_participants
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS forwarded_from_message_id INT NULL REFERENCES chat_messages(id) ON DELETE SET NULL;

-- 5. Explicit Notification Audience Scope (PUBLIC vs TARGETED)
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS audience_scope VARCHAR(20) NOT NULL DEFAULT 'TARGETED';
