-- Durable business-event outbox shared by operational modules.
CREATE TABLE IF NOT EXISTS business_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_key VARCHAR(190) NOT NULL UNIQUE,
  event_type VARCHAR(100) NOT NULL,
  owner_module VARCHAR(60) NOT NULL,
  entity_type VARCHAR(80) NOT NULL,
  entity_id VARCHAR(100) NOT NULL,
  property_id INT NULL,
  actor_user_id INT NULL,
  payload JSON NOT NULL,
  status ENUM('PENDING', 'PROCESSING', 'RETRY', 'DELIVERED', 'DEAD') NOT NULL DEFAULT 'PENDING',
  attempt_count INT NOT NULL DEFAULT 0,
  available_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_at TIMESTAMP NULL,
  delivered_at TIMESTAMP NULL,
  last_error TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_business_events_queue (status, available_at, id),
  INDEX idx_business_events_entity (owner_module, entity_type, entity_id),
  INDEX idx_business_events_property (property_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS business_event_attempts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  business_event_id BIGINT NOT NULL,
  attempt_number INT NOT NULL,
  status ENUM('DELIVERED', 'RETRY', 'DEAD') NOT NULL,
  error_message TEXT NULL,
  started_at TIMESTAMP NOT NULL,
  finished_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_business_event_attempt (business_event_id, attempt_number),
  INDEX idx_business_event_attempts_event (business_event_id, attempt_number),
  CONSTRAINT fk_business_event_attempts_event FOREIGN KEY (business_event_id)
    REFERENCES business_events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE notifications ADD COLUMN idempotency_key VARCHAR(190) NULL;
ALTER TABLE notifications ADD UNIQUE KEY uq_notifications_idempotency (idempotency_key);
ALTER TABLE notifications ADD COLUMN resolved_at TIMESTAMP NULL;
