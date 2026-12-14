-- Property deletion requests from Owners to assigned Managers.
CREATE TABLE IF NOT EXISTS property_deletion_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NULL,
  requested_by_id INT NOT NULL,
  manager_id INT NOT NULL,
  mode ENUM('archive', 'delete') NOT NULL DEFAULT 'delete',
  reason TEXT NULL,
  status ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  reviewed_by_id INT NULL,
  review_notes TEXT NULL,
  reviewed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pdr_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE SET NULL,
  CONSTRAINT fk_pdr_requester FOREIGN KEY (requested_by_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdr_manager FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdr_reviewer FOREIGN KEY (reviewed_by_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pdr_manager_status (manager_id, status),
  INDEX idx_pdr_property_status (property_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
