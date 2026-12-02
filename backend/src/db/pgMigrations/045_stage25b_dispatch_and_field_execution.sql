-- Migration 045: Stage 2.5B Advanced Technician Dispatch & Field Execution

-- 1. Optional property geofence coordinates (safe if not already present)
ALTER TABLE properties ADD COLUMN IF NOT EXISTS latitude NUMERIC(10, 7) NULL;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS longitude NUMERIC(10, 7) NULL;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS geofence_radius_meters INTEGER NOT NULL DEFAULT 250;

-- 2. Technician identity mapping audit log (explicit admin confirmation; never silent)
CREATE TABLE IF NOT EXISTS technician_identity_audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  action VARCHAR(30) NOT NULL, -- CONFIRMED, UNLINKED
  match_signal VARCHAR(50) NULL, -- EMAIL_CANDIDATE, MANUAL_ADMIN
  performed_by_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tech_id_audit_user ON technician_identity_audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_tech_id_audit_emp ON technician_identity_audit_logs(employee_id);

-- 3. Active & historical technician dispatch assignments (separate from maintenance_requests.status)
CREATE TABLE IF NOT EXISTS maintenance_dispatches (
  id SERIAL PRIMARY KEY,
  maintenance_id INTEGER NOT NULL REFERENCES maintenance_requests(id) ON DELETE CASCADE,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  technician_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  dispatched_by_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  dispatch_reason TEXT NULL,
  eligibility_status VARCHAR(40) NOT NULL,
  workload_at_dispatch INTEGER NOT NULL DEFAULT 0,
  workload_warning_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  workload_acknowledgement_reason TEXT NULL,
  acceptance_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_ACCEPTANCE', -- PENDING_ACCEPTANCE, ACCEPTED, REJECTED, REASSIGNED
  accepted_at TIMESTAMPTZ NULL,
  rejected_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  arrival_status VARCHAR(30) NOT NULL DEFAULT 'NOT_ARRIVED', -- NOT_ARRIVED, PROXIMITY_VERIFIED, PROXIMITY_UNVERIFIED, LOCATION_UNAVAILABLE
  arrived_at TIMESTAMPTZ NULL,
  arrival_latitude NUMERIC(10, 7) NULL,
  arrival_longitude NUMERIC(10, 7) NULL,
  arrival_accuracy_meters NUMERIC(10, 2) NULL,
  arrival_distance_meters NUMERIC(10, 2) NULL,
  execution_stage VARCHAR(40) NOT NULL DEFAULT 'DISPATCHED', -- DISPATCHED, ACCEPTED, REJECTED, ARRIVED, IN_EXECUTION, BLOCKED, COMPLETION_SUBMITTED, RESOLVED, CANCELLED
  completion_submitted_at TIMESTAMPTZ NULL,
  escalated_at TIMESTAMPTZ NULL,
  escalation_reason TEXT NULL,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mdisp_maint ON maintenance_dispatches(maintenance_id, is_current);
CREATE INDEX IF NOT EXISTS idx_mdisp_tech ON maintenance_dispatches(technician_user_id, is_current);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdisp_current_per_maint ON maintenance_dispatches(maintenance_id) WHERE is_current = TRUE;

-- 4. Append-only dispatch & assignment history
CREATE TABLE IF NOT EXISTS maintenance_dispatch_history (
  id SERIAL PRIMARY KEY,
  maintenance_id INTEGER NOT NULL REFERENCES maintenance_requests(id) ON DELETE CASCADE,
  dispatch_id INTEGER NULL REFERENCES maintenance_dispatches(id) ON DELETE SET NULL,
  previous_technician_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  new_technician_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(50) NOT NULL,
  actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NULL,
  metadata_json JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mdisp_hist_maint ON maintenance_dispatch_history(maintenance_id, created_at DESC);

-- 5. Field execution timeline events (progress, blockers, assistance requests)
CREATE TABLE IF NOT EXISTS maintenance_execution_events (
  id SERIAL PRIMARY KEY,
  maintenance_id INTEGER NOT NULL REFERENCES maintenance_requests(id) ON DELETE CASCADE,
  dispatch_id INTEGER NULL REFERENCES maintenance_dispatches(id) ON DELETE SET NULL,
  actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type VARCHAR(40) NOT NULL, -- ACCEPTED, REJECTED, ARRIVAL, WORK_STARTED, PROGRESS_UPDATE, DELAY_BLOCKER, ASSISTANCE_REQUEST, COMPLETION_SUBMITTED, ESCALATED
  summary TEXT NOT NULL,
  is_blocker BOOLEAN NOT NULL DEFAULT FALSE,
  assistance_requested BOOLEAN NOT NULL DEFAULT FALSE,
  metadata_json JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mevt_maint ON maintenance_execution_events(maintenance_id, created_at ASC);

-- 6. Geofence exceptions (separate from attendance verification)
CREATE TABLE IF NOT EXISTS maintenance_geofence_exceptions (
  id SERIAL PRIMARY KEY,
  maintenance_id INTEGER NOT NULL REFERENCES maintenance_requests(id) ON DELETE CASCADE,
  dispatch_id INTEGER NULL REFERENCES maintenance_dispatches(id) ON DELETE SET NULL,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  technician_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  latitude NUMERIC(10, 7) NULL,
  longitude NUMERIC(10, 7) NULL,
  accuracy_meters NUMERIC(10, 2) NULL,
  distance_meters NUMERIC(10, 2) NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- PENDING, APPROVED, REJECTED
  reviewed_by_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  review_notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mgeo_maint ON maintenance_geofence_exceptions(maintenance_id, status);

-- 7. Evidence exemptions (requires Manager/Ops Manager review; cannot self-approve)
CREATE TABLE IF NOT EXISTS maintenance_evidence_exemptions (
  id SERIAL PRIMARY KEY,
  maintenance_id INTEGER NOT NULL REFERENCES maintenance_requests(id) ON DELETE CASCADE,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  evidence_category VARCHAR(40) NOT NULL DEFAULT 'BEFORE_AFTER', -- BEFORE, DURING, AFTER, BEFORE_AFTER
  requested_by_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- PENDING, APPROVED, REJECTED
  reviewed_by_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  review_notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mev_ex_maint ON maintenance_evidence_exemptions(maintenance_id, status);

-- 8. Technician completion reports (separate from formal Manager/Ops Manager resolution)
CREATE TABLE IF NOT EXISTS maintenance_completion_reports (
  id SERIAL PRIMARY KEY,
  maintenance_id INTEGER NOT NULL UNIQUE REFERENCES maintenance_requests(id) ON DELETE CASCADE,
  dispatch_id INTEGER NULL REFERENCES maintenance_dispatches(id) ON DELETE SET NULL,
  submitted_by_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  work_performed TEXT NOT NULL,
  root_cause TEXT NOT NULL,
  repair_outcome VARCHAR(60) NOT NULL, -- FIXED, PARTIAL_FIX, TEMPORARY_MITIGATION, REQUIRES_PARTS
  materials_used TEXT NULL,
  labour_minutes INTEGER NULL,
  parts_replaced TEXT NULL,
  outstanding_issues TEXT NULL,
  recommendations TEXT NULL,
  actual_cost NUMERIC(12, 2) NULL,
  evidence_satisfied BOOLEAN NOT NULL DEFAULT FALSE,
  exemption_id INTEGER NULL REFERENCES maintenance_evidence_exemptions(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 9. Seed overdue threshold setting if absent
INSERT INTO system_settings (category, setting_key, setting_value, description)
VALUES
  ('maintenance', 'maintenance_acceptance_overdue_minutes', '30', 'Minutes before an unaccepted technician dispatch is flagged overdue'),
  ('maintenance', 'maintenance_completion_overdue_hours', '24', 'Hours before an in-progress work order is flagged overdue')
ON CONFLICT (setting_key) DO NOTHING;
