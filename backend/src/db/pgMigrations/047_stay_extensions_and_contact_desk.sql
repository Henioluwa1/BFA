-- ============================================================
-- Migration 047: Guest Stay Extensions & Contact Desk Manager Chat Integration
-- BFA Apartments Management System (PostgreSQL / Aiven)
-- ============================================================

-- 1. Stay Extensions Table (linked permanently to original reservation)
CREATE TABLE IF NOT EXISTS stay_extensions (
  id SERIAL PRIMARY KEY,
  extension_reference VARCHAR(32) NOT NULL UNIQUE,
  reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE RESTRICT,
  original_reservation_code VARCHAR(50) NOT NULL,
  property_id INT NOT NULL,
  apartment_id INT NOT NULL,
  guest_id INT NULL,
  guest_name VARCHAR(150) NOT NULL,
  guest_email VARCHAR(255) NULL,
  guest_phone VARCHAR(60) NULL,

  original_check_in_date DATE NOT NULL,
  original_check_out_date DATE NOT NULL,
  requested_check_out_date DATE NOT NULL,
  approved_check_out_date DATE NULL,
  requested_nights INT NOT NULL DEFAULT 1,
  approved_nights INT NULL,

  approved_nightly_rate NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  additional_charges NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  extension_total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,

  guest_reason TEXT NULL,
  receptionist_notes TEXT NULL,
  is_overdue_at_request BOOLEAN NOT NULL DEFAULT FALSE,

  status VARCHAR(45) NOT NULL DEFAULT 'PENDING_MANAGER_REVIEW',
  requested_by_role VARCHAR(30) NOT NULL DEFAULT 'GUEST',
  requested_by_user_id INT NULL,
  assigned_receptionist_id INT NULL,

  reviewed_by_manager_id INT NULL,
  reviewed_by_manager_role VARCHAR(40) NULL,
  reviewed_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  manager_notes TEXT NULL,

  guest_decision VARCHAR(30) NULL,
  guest_decision_at TIMESTAMPTZ NULL,

  payment_method VARCHAR(40) NULL,
  payment_status VARCHAR(40) NOT NULL DEFAULT 'PAYMENT_PENDING',
  payment_proof_path TEXT NULL,
  payment_transaction_ref VARCHAR(120) NULL,
  payment_verified_by_id INT NULL,
  payment_verified_at TIMESTAMPTZ NULL,

  linked_inquiry_id INT NULL,
  linked_inquiry_reference VARCHAR(32) NULL,
  confirmed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_se_reservation ON stay_extensions (reservation_id, status);
CREATE INDEX IF NOT EXISTS idx_se_property ON stay_extensions (property_id, status);
CREATE INDEX IF NOT EXISTS idx_se_apartment ON stay_extensions (apartment_id, status);
CREATE INDEX IF NOT EXISTS idx_se_reference ON stay_extensions (extension_reference);

-- 2. Stay Extension Audit Trail
CREATE TABLE IF NOT EXISTS stay_extension_audit_logs (
  id SERIAL PRIMARY KEY,
  extension_id INT NOT NULL REFERENCES stay_extensions(id) ON DELETE CASCADE,
  action VARCHAR(80) NOT NULL,
  actor_role VARCHAR(40) NULL,
  actor_user_id INT NULL,
  actor_name VARCHAR(150) NULL,
  details_json JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_seal_extension ON stay_extension_audit_logs (extension_id, created_at);

-- 3. Contact Inquiries linkage & atomic Manager case ownership
ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS claimed_by_manager_id INT NULL;
ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ NULL;
ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS linked_extension_id INT NULL;
ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS linked_extension_reference VARCHAR(32) NULL;
ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS chat_dispatched_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_ci_linked_ext ON contact_inquiries (linked_extension_id) WHERE linked_extension_id IS NOT NULL;
