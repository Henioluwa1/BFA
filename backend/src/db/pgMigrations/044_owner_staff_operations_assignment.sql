-- Migration 044: Owner Staff Management & Operational Responsibility Assignment Centre

-- 1. Add optional phone column to users for Admin/Manager staff directory
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40) NULL;

-- 2. Primary operational responsibility assignments (strictly one primary assignee per operation_key)
CREATE TABLE IF NOT EXISTS operational_assignments (
  id SERIAL PRIMARY KEY,
  operation_key VARCHAR(80) NOT NULL UNIQUE,
  operation_name VARCHAR(160) NOT NULL,
  category VARCHAR(100) NOT NULL,
  property_id INTEGER NULL REFERENCES properties(id) ON DELETE SET NULL,
  assigned_user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  assigned_role VARCHAR(40) NULL,
  assignment_status VARCHAR(30) NOT NULL DEFAULT 'UNASSIGNED',
  assigned_by_user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_op_assign_user ON operational_assignments(assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_op_assign_cat ON operational_assignments(category);
CREATE INDEX IF NOT EXISTS idx_op_assign_status ON operational_assignments(assignment_status);

-- 3. Append-only assignment & staff governance audit history (never overwritten)
CREATE TABLE IF NOT EXISTS operational_assignment_audit_logs (
  id SERIAL PRIMARY KEY,
  operation_key VARCHAR(80) NOT NULL,
  operation_name VARCHAR(160) NOT NULL,
  previous_user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  previous_user_name VARCHAR(160) NULL,
  new_user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  new_user_name VARCHAR(160) NULL,
  action VARCHAR(50) NOT NULL,
  assignment_method VARCHAR(30) NOT NULL,
  performed_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  performed_by_name VARCHAR(160) NULL,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_op_audit_key ON operational_assignment_audit_logs(operation_key);
CREATE INDEX IF NOT EXISTS idx_op_audit_prev_user ON operational_assignment_audit_logs(previous_user_id);
CREATE INDEX IF NOT EXISTS idx_op_audit_new_user ON operational_assignment_audit_logs(new_user_id);
CREATE INDEX IF NOT EXISTS idx_op_audit_created ON operational_assignment_audit_logs(created_at DESC);
