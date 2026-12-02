-- Migration 045: Stage 2.5B Advanced Technician Dispatch & Field Execution (MySQL)

ALTER TABLE properties ADD COLUMN IF NOT EXISTS latitude DECIMAL(10, 7) NULL;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS longitude DECIMAL(10, 7) NULL;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS geofence_radius_meters INT NOT NULL DEFAULT 250;

CREATE TABLE IF NOT EXISTS technician_identity_audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  employee_id INT NOT NULL,
  action VARCHAR(30) NOT NULL,
  match_signal VARCHAR(50) NULL,
  performed_by_id INT NOT NULL,
  notes TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_tech_id_audit_user (user_id),
  INDEX idx_tech_id_audit_emp (employee_id)
);

CREATE TABLE IF NOT EXISTS maintenance_dispatches (
  id INT AUTO_INCREMENT PRIMARY KEY,
  maintenance_id INT NOT NULL,
  property_id INT NOT NULL,
  technician_user_id INT NOT NULL,
  employee_id INT NOT NULL,
  dispatched_by_id INT NOT NULL,
  dispatch_reason TEXT NULL,
  eligibility_status VARCHAR(40) NOT NULL,
  workload_at_dispatch INT NOT NULL DEFAULT 0,
  workload_warning_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  workload_acknowledgement_reason TEXT NULL,
  acceptance_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
  accepted_at TIMESTAMP NULL,
  rejected_at TIMESTAMP NULL,
  rejection_reason TEXT NULL,
  arrival_status VARCHAR(30) NOT NULL DEFAULT 'NOT_ARRIVED',
  arrived_at TIMESTAMP NULL,
  arrival_latitude DECIMAL(10, 7) NULL,
  arrival_longitude DECIMAL(10, 7) NULL,
  arrival_accuracy_meters DECIMAL(10, 2) NULL,
  arrival_distance_meters DECIMAL(10, 2) NULL,
  execution_stage VARCHAR(40) NOT NULL DEFAULT 'DISPATCHED',
  completion_submitted_at TIMESTAMP NULL,
  escalated_at TIMESTAMP NULL,
  escalation_reason TEXT NULL,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_mdisp_maint (maintenance_id, is_current),
  INDEX idx_mdisp_tech (technician_user_id, is_current)
);

CREATE TABLE IF NOT EXISTS maintenance_dispatch_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  maintenance_id INT NOT NULL,
  dispatch_id INT NULL,
  previous_technician_id INT NULL,
  new_technician_id INT NULL,
  action VARCHAR(50) NOT NULL,
  actor_user_id INT NOT NULL,
  reason TEXT NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mdisp_hist_maint (maintenance_id, created_at)
);

CREATE TABLE IF NOT EXISTS maintenance_execution_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  maintenance_id INT NOT NULL,
  dispatch_id INT NULL,
  actor_user_id INT NOT NULL,
  event_type VARCHAR(40) NOT NULL,
  summary TEXT NOT NULL,
  is_blocker BOOLEAN NOT NULL DEFAULT FALSE,
  assistance_requested BOOLEAN NOT NULL DEFAULT FALSE,
  metadata_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mevt_maint (maintenance_id, created_at)
);

CREATE TABLE IF NOT EXISTS maintenance_geofence_exceptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  maintenance_id INT NOT NULL,
  dispatch_id INT NULL,
  property_id INT NOT NULL,
  technician_user_id INT NOT NULL,
  reason TEXT NOT NULL,
  latitude DECIMAL(10, 7) NULL,
  longitude DECIMAL(10, 7) NULL,
  accuracy_meters DECIMAL(10, 2) NULL,
  distance_meters DECIMAL(10, 2) NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  reviewed_by_id INT NULL,
  reviewed_at TIMESTAMP NULL,
  review_notes TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mgeo_maint (maintenance_id, status)
);

CREATE TABLE IF NOT EXISTS maintenance_evidence_exemptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  maintenance_id INT NOT NULL,
  property_id INT NOT NULL,
  evidence_category VARCHAR(40) NOT NULL DEFAULT 'BEFORE_AFTER',
  requested_by_id INT NOT NULL,
  reason TEXT NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  reviewed_by_id INT NULL,
  reviewed_at TIMESTAMP NULL,
  review_notes TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mev_ex_maint (maintenance_id, status)
);

CREATE TABLE IF NOT EXISTS maintenance_completion_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  maintenance_id INT NOT NULL UNIQUE,
  dispatch_id INT NULL,
  submitted_by_id INT NOT NULL,
  work_performed TEXT NOT NULL,
  root_cause TEXT NOT NULL,
  repair_outcome VARCHAR(60) NOT NULL,
  materials_used TEXT NULL,
  labour_minutes INT NULL,
  parts_replaced TEXT NULL,
  outstanding_issues TEXT NULL,
  recommendations TEXT NULL,
  actual_cost DECIMAL(12, 2) NULL,
  evidence_satisfied BOOLEAN NOT NULL DEFAULT FALSE,
  exemption_id INT NULL,
  submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT IGNORE INTO system_settings (category, setting_key, setting_value, description)
VALUES
  ('maintenance', 'maintenance_acceptance_overdue_minutes', '30', 'Minutes before an unaccepted technician dispatch is flagged overdue'),
  ('maintenance', 'maintenance_completion_overdue_hours', '24', 'Hours before an in-progress work order is flagged overdue');
