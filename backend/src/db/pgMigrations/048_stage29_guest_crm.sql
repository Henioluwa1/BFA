-- ============================================================================
-- Migration 048: Stage 2.9 Guest Relationship Management (CRM) & Experience
-- Forward-only | PostgreSQL 18 / Aiven compatible
-- ============================================================================

-- 1. Extend existing guests table (no duplicate guest table)
ALTER TABLE guests ADD COLUMN IF NOT EXISTS guest_reference VARCHAR(32) NULL;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS preferences_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS special_requests TEXT NULL;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS internal_notes TEXT NULL;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS vip_tier VARCHAR(30) NOT NULL DEFAULT 'STANDARD';
ALTER TABLE guests ADD COLUMN IF NOT EXISTS is_merged BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS merged_into_guest_id INT NULL;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS id_document_path TEXT NULL;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS id_document_filename VARCHAR(255) NULL;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS id_document_mime VARCHAR(100) NULL;

UPDATE guests
SET guest_reference = 'BFA-GST-' || LPAD(id::text, 6, '0')
WHERE guest_reference IS NULL;

DO $$ BEGIN
  ALTER TABLE guests ADD CONSTRAINT uq_guests_reference UNIQUE (guest_reference);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE guests ADD CONSTRAINT fk_guests_merged_into FOREIGN KEY (merged_into_guest_id) REFERENCES guests(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_guests_reference ON guests (guest_reference);
CREATE INDEX IF NOT EXISTS idx_guests_active_merged ON guests (is_merged, status);

-- 2. Controlled Guest Merge Audit Log
CREATE TABLE IF NOT EXISTS guest_merge_logs (
  id SERIAL PRIMARY KEY,
  source_guest_id INT NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  target_guest_id INT NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  merged_by_id INT NULL,
  merge_reason TEXT NOT NULL,
  snapshot_json JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gml_target ON guest_merge_logs (target_guest_id, created_at);

-- 3. Guest Service Requests (integrates with Stage 2.5 Maintenance & Stage 2.6 Housekeeping)
CREATE TABLE IF NOT EXISTS guest_service_requests (
  id SERIAL PRIMARY KEY,
  request_code VARCHAR(32) NOT NULL UNIQUE,
  guest_id INT NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  reservation_id INT NULL REFERENCES reservations(id) ON DELETE SET NULL,
  property_id INT NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  apartment_id INT NULL REFERENCES apartments(id) ON DELETE SET NULL,
  category VARCHAR(40) NOT NULL CHECK (category IN (
    'EXTRA_CLEANING', 'LINEN_REPLACEMENT', 'ADDITIONAL_AMENITIES',
    'MAINTENANCE_ASSISTANCE', 'INTERNET_CONNECTIVITY', 'APPLIANCE_ISSUE', 'GENERAL_ASSISTANCE'
  )),
  description TEXT NOT NULL,
  priority VARCHAR(20) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  status VARCHAR(25) NOT NULL DEFAULT 'OPEN' CHECK (status IN (
    'OPEN', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_GUEST', 'RESOLVED', 'CANCELLED'
  )),
  assigned_to_id INT NULL,
  assigned_department VARCHAR(60) NULL,
  linked_housekeeping_task_id INT NULL,
  linked_maintenance_request_id INT NULL,
  resolution_notes TEXT NULL,
  guest_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  guest_confirmed_at TIMESTAMPTZ NULL,
  resolved_by_id INT NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_by_id INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gsr_guest ON guest_service_requests (guest_id, created_at);
CREATE INDEX IF NOT EXISTS idx_gsr_prop_status ON guest_service_requests (property_id, status);
CREATE INDEX IF NOT EXISTS idx_gsr_assignee ON guest_service_requests (assigned_to_id, status);

CREATE TABLE IF NOT EXISTS guest_service_request_history (
  id SERIAL PRIMARY KEY,
  service_request_id INT NOT NULL REFERENCES guest_service_requests(id) ON DELETE CASCADE,
  previous_status VARCHAR(25) NULL,
  new_status VARCHAR(25) NOT NULL,
  changed_by_id INT NULL,
  note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gsrh_req ON guest_service_request_history (service_request_id, created_at);

-- 4. Post-Checkout Guest Feedback (1 submission per stay unless authorised correction)
CREATE TABLE IF NOT EXISTS guest_feedback (
  id SERIAL PRIMARY KEY,
  feedback_code VARCHAR(32) NOT NULL UNIQUE,
  guest_id INT NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  reservation_id INT NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE RESTRICT,
  property_id INT NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  apartment_id INT NULL REFERENCES apartments(id) ON DELETE SET NULL,
  overall_rating INT NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  cleanliness_rating INT NULL CHECK (cleanliness_rating BETWEEN 1 AND 5),
  comfort_rating INT NULL CHECK (comfort_rating BETWEEN 1 AND 5),
  communication_rating INT NULL CHECK (communication_rating BETWEEN 1 AND 5),
  review_text TEXT NULL,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  correction_count INT NOT NULL DEFAULT 0,
  corrected_by_id INT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gf_prop ON guest_feedback (property_id, submitted_at);
CREATE INDEX IF NOT EXISTS idx_gf_guest ON guest_feedback (guest_id);

-- 5. Guest Complaint Management (separate internal notes vs guest-facing response)
CREATE TABLE IF NOT EXISTS guest_complaints (
  id SERIAL PRIMARY KEY,
  complaint_code VARCHAR(32) NOT NULL UNIQUE,
  guest_id INT NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
  reservation_id INT NULL REFERENCES reservations(id) ON DELETE SET NULL,
  property_id INT NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  apartment_id INT NULL REFERENCES apartments(id) ON DELETE SET NULL,
  linked_inquiry_id INT NULL,
  category VARCHAR(60) NOT NULL DEFAULT 'GENERAL',
  subject VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  priority VARCHAR(20) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL', 'HIGH', 'URGENT')),
  status VARCHAR(25) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'INVESTIGATING', 'ESCALATED', 'RESOLVED', 'REOPENED', 'CLOSED')),
  assigned_to_id INT NULL,
  escalated_to_id INT NULL,
  escalated_at TIMESTAMPTZ NULL,
  escalation_reason TEXT NULL,
  guest_facing_response TEXT NULL,
  internal_notes TEXT NULL,
  resolution_notes TEXT NULL,
  reopen_reason TEXT NULL,
  reopened_count INT NOT NULL DEFAULT 0,
  resolved_by_id INT NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_by_id INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gc_prop_status ON guest_complaints (property_id, status);
CREATE INDEX IF NOT EXISTS idx_gc_guest ON guest_complaints (guest_id);

-- 6. Guest Retention & Configurable Loyalty Tiers (no auto monetary rate overrides)
CREATE TABLE IF NOT EXISTS loyalty_tiers (
  id SERIAL PRIMARY KEY,
  tier_code VARCHAR(30) NOT NULL UNIQUE,
  tier_name VARCHAR(80) NOT NULL,
  min_completed_stays INT NOT NULL DEFAULT 0,
  benefits_description TEXT NOT NULL,
  perks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO loyalty_tiers (tier_code, tier_name, min_completed_stays, benefits_description, perks_json, sort_order) VALUES
('STANDARD', 'Standard Member', 0, 'Welcome check-in concierge and priority communication support.', '["Digital Welcome Guide","24/7 Contact Desk Support"]'::jsonb, 1),
('SILVER', 'Silver Returning Guest', 2, 'Priority early check-in request review and preferred room notes.', '["Priority Early Check-In Review","Saved Stay Preferences"]'::jsonb, 2),
('GOLD', 'Gold Loyal Guest', 5, 'Complimentary welcome amenity setup and priority unit readiness.', '["Welcome Amenity Setup","Priority Unit Readiness","Dedicated Manager Escalation"]'::jsonb, 3),
('PLATINUM', 'Platinum Ambassador', 10, 'Highest-tier concierge preference handling (subject to approved rate rules).', '["Dedicated Concierge Contact","Priority Late Checkout Review","Complimentary Extra Linen Request"]'::jsonb, 4)
ON CONFLICT (tier_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS guest_loyalty_memberships (
  id SERIAL PRIMARY KEY,
  guest_id INT NOT NULL UNIQUE REFERENCES guests(id) ON DELETE CASCADE,
  tier_id INT NULL REFERENCES loyalty_tiers(id) ON DELETE SET NULL,
  tier_code VARCHAR(30) NOT NULL DEFAULT 'STANDARD',
  total_completed_stays INT NOT NULL DEFAULT 0,
  last_stay_date DATE NULL,
  next_reservation_date DATE NULL,
  segment VARCHAR(30) NOT NULL DEFAULT 'NEW' CHECK (segment IN ('NEW', 'REPEAT', 'VIP', 'AT_RISK')),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS guest_loyalty_history (
  id SERIAL PRIMARY KEY,
  guest_id INT NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  previous_tier_code VARCHAR(30) NULL,
  new_tier_code VARCHAR(30) NOT NULL,
  reason TEXT NULL,
  changed_by_id INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_glh_guest ON guest_loyalty_history (guest_id, created_at);

-- 7. Guest Communication Automation Templates & Idempotency Dispatch Log
CREATE TABLE IF NOT EXISTS guest_communication_templates (
  id SERIAL PRIMARY KEY,
  event_key VARCHAR(50) NOT NULL UNIQUE,
  event_name VARCHAR(120) NOT NULL,
  channel VARCHAR(30) NOT NULL DEFAULT 'IN_APP',
  subject_template VARCHAR(200) NOT NULL,
  body_template TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_id INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO guest_communication_templates (event_key, event_name, channel, subject_template, body_template, is_enabled) VALUES
('RESERVATION_CONFIRMATION', 'Reservation Confirmation', 'IN_APP', 'Reservation {{reservationCode}} Confirmed', 'Dear {{guestName}}, your reservation {{reservationCode}} at {{propertyName}} is confirmed.', TRUE),
('PRE_ARRIVAL_REMINDER', 'Pre-Arrival Reminder', 'IN_APP', 'Upcoming Stay at {{propertyName}}', 'Dear {{guestName}}, we look forward to welcoming you on {{checkInDate}}.', TRUE),
('CHECKIN_INSTRUCTIONS', 'Check-In Instructions', 'IN_APP', 'Check-In Guide for {{unitNumber}}', 'Dear {{guestName}}, your unit {{unitNumber}} is being prepared for check-in.', TRUE),
('CHECKIN_ASSISTANCE', 'Check-In Assistance', 'IN_APP', 'Welcome to {{propertyName}}', 'Dear {{guestName}}, please reach out via Contact Desk if you need any assistance settling in.', TRUE),
('STAY_EXTENSION_ACK', 'Stay Extension Acknowledgement', 'IN_APP', 'Extension Request Received', 'Dear {{guestName}}, your stay extension request for {{reservationCode}} has been logged.', TRUE),
('SERVICE_REQUEST_UPDATE', 'Service Request Update', 'IN_APP', 'Service Request {{requestCode}} Update', 'Dear {{guestName}}, your request {{requestCode}} status is now {{status}}.', TRUE),
('COMPLAINT_ACK', 'Complaint Acknowledgement', 'IN_APP', 'Complaint {{complaintCode}} Logged', 'Dear {{guestName}}, our management team has logged complaint {{complaintCode}} and is reviewing it.', TRUE),
('CHECKOUT_REMINDER', 'Checkout Reminder', 'IN_APP', 'Checkout Reminder for {{reservationCode}}', 'Dear {{guestName}}, your scheduled checkout is on {{checkOutDate}}.', TRUE),
('FEEDBACK_INVITATION', 'Feedback Invitation', 'IN_APP', 'Share Your Experience at {{propertyName}}', 'Dear {{guestName}}, thank you for staying with us. Please rate your stay for {{reservationCode}}.', TRUE),
('POST_STAY_FOLLOWUP', 'Post-Stay Follow-Up', 'IN_APP', 'Thank You from {{propertyName}}', 'Dear {{guestName}}, we appreciate your stay and hope to host you again soon.', TRUE)
ON CONFLICT (event_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS guest_communication_dispatches (
  id SERIAL PRIMARY KEY,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  event_key VARCHAR(50) NOT NULL,
  guest_id INT NULL REFERENCES guests(id) ON DELETE SET NULL,
  reservation_id INT NULL REFERENCES reservations(id) ON DELETE SET NULL,
  channel VARCHAR(30) NOT NULL DEFAULT 'IN_APP',
  delivery_status VARCHAR(40) NOT NULL DEFAULT 'IN_APP_SENT',
  recipient_user_id INT NULL,
  message_preview TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gcd_guest ON guest_communication_dispatches (guest_id, created_at);
