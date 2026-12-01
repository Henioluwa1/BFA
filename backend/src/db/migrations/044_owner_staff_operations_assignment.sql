-- Migration 044: Owner Staff Management & Operational Responsibility Assignment Centre

-- 1. Add optional phone column to users for Admin/Manager staff directory
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40) NULL;

-- 2. Primary operational responsibility assignments (strictly one primary assignee per operation_key)
CREATE TABLE IF NOT EXISTS operational_assignments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  operation_key VARCHAR(80) NOT NULL UNIQUE,
  operation_name VARCHAR(160) NOT NULL,
  category VARCHAR(100) NOT NULL,
  property_id INT NULL,
  assigned_user_id INT NULL,
  assigned_role VARCHAR(40) NULL,
  assignment_status VARCHAR(30) NOT NULL DEFAULT 'UNASSIGNED',
  assigned_by_user_id INT NULL,
  assigned_at TIMESTAMP NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_op_assign_user (assigned_user_id),
  INDEX idx_op_assign_cat (category),
  INDEX idx_op_assign_status (assignment_status),
  CONSTRAINT fk_op_assign_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE SET NULL,
  CONSTRAINT fk_op_assign_user FOREIGN KEY (assigned_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_op_assign_by FOREIGN KEY (assigned_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- 3. Append-only assignment & staff governance audit history (never overwritten)
CREATE TABLE IF NOT EXISTS operational_assignment_audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  operation_key VARCHAR(80) NOT NULL,
  operation_name VARCHAR(160) NOT NULL,
  previous_user_id INT NULL,
  previous_user_name VARCHAR(160) NULL,
  new_user_id INT NULL,
  new_user_name VARCHAR(160) NULL,
  action VARCHAR(50) NOT NULL,
  assignment_method VARCHAR(30) NOT NULL,
  performed_by_user_id INT NOT NULL,
  performed_by_name VARCHAR(160) NULL,
  reason TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_op_audit_key (operation_key),
  INDEX idx_op_audit_prev_user (previous_user_id),
  INDEX idx_op_audit_new_user (new_user_id),
  INDEX idx_op_audit_created (created_at),
  CONSTRAINT fk_op_audit_prev FOREIGN KEY (previous_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_op_audit_new FOREIGN KEY (new_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_op_audit_by FOREIGN KEY (performed_by_user_id) REFERENCES users(id) ON DELETE RESTRICT
);
