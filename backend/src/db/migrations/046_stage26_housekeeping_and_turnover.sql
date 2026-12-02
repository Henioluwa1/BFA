-- Migration: 046_stage26_housekeeping_and_turnover.sql (MySQL/TiDB compatible mirror)
-- Stage 2.6: Housekeeping, Unit Turnover, Configurable Checklists, Evidence Governance & Inspection Integration

CREATE TABLE IF NOT EXISTS housekeeping_checklist_templates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NULL,
  category VARCHAR(50) NOT NULL DEFAULT 'ALL',
  area_key VARCHAR(60) NOT NULL,
  area_label VARCHAR(120) NOT NULL,
  item_label VARCHAR(255) NOT NULL,
  is_required TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS housekeeping_tasks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  task_code VARCHAR(60) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  apartment_id INT NOT NULL,
  reservation_id INT NULL,
  guest_id INT NULL,
  guest_name_snapshot VARCHAR(200) NULL,
  category VARCHAR(50) NOT NULL DEFAULT 'CHECKOUT_TURNOVER',
  priority VARCHAR(20) NOT NULL DEFAULT 'NORMAL',
  status VARCHAR(40) NOT NULL DEFAULT 'UNASSIGNED',
  assigned_user_id INT NULL,
  assigned_employee_id INT NULL,
  assigned_by_id INT NULL,
  assigned_at DATETIME NULL,
  checkout_at DATETIME NULL,
  expected_completion_at DATETIME NULL,
  accepted_at DATETIME NULL,
  started_at DATETIME NULL,
  submitted_for_inspection_at DATETIME NULL,
  completed_at DATETIME NULL,
  reclean_count INT NOT NULL DEFAULT 0,
  instructions TEXT NULL,
  attendant_notes TEXT NULL,
  missing_supplies_note TEXT NULL,
  access_issue_note TEXT NULL,
  latest_inspection_id INT NULL,
  linked_maintenance_id INT NULL,
  requires_inspection TINYINT(1) NOT NULL DEFAULT 1,
  evidence_exempt TINYINT(1) NOT NULL DEFAULT 0,
  overdue_escalated_at DATETIME NULL,
  created_by_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS housekeeping_task_checklist_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  task_id INT NOT NULL,
  area_key VARCHAR(60) NOT NULL,
  area_label VARCHAR(120) NOT NULL,
  item_label VARCHAR(255) NOT NULL,
  is_required TINYINT(1) NOT NULL DEFAULT 1,
  is_completed TINYINT(1) NOT NULL DEFAULT 0,
  completed_by_id INT NULL,
  completed_at DATETIME NULL,
  inspection_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  inspector_notes TEXT NULL,
  inspected_by_id INT NULL,
  inspected_at DATETIME NULL,
  sort_order INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS housekeeping_task_evidence (
  id INT AUTO_INCREMENT PRIMARY KEY,
  task_id INT NOT NULL,
  property_id INT NOT NULL,
  apartment_id INT NOT NULL,
  evidence_stage VARCHAR(30) NOT NULL DEFAULT 'AFTER',
  original_filename VARCHAR(255) NOT NULL,
  stored_filename VARCHAR(255) NOT NULL,
  storage_relative_path VARCHAR(500) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size_bytes INT NOT NULL,
  sha256_hash VARCHAR(64) NOT NULL,
  caption VARCHAR(255) NULL,
  uploaded_by_id INT NOT NULL,
  uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS housekeeping_evidence_exemptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  task_id INT NOT NULL,
  requested_by_id INT NOT NULL,
  reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  reviewed_by_id INT NULL,
  review_notes TEXT NULL,
  reviewed_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS housekeeping_task_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  task_id INT NOT NULL,
  actor_user_id INT NULL,
  actor_role VARCHAR(50) NULL,
  event_type VARCHAR(60) NOT NULL,
  summary TEXT NOT NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
