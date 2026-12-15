ALTER TABLE properties ADD COLUMN IF NOT EXISTS property_type VARCHAR(30) NOT NULL DEFAULT 'ACCOMMODATION';
UPDATE properties SET property_type = 'EVENT_VENUE' WHERE property_type = 'ACCOMMODATION' AND category = 'EVENT_CENTRE';

CREATE TABLE IF NOT EXISTS event_spaces (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  space_code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  capacity INT NOT NULL DEFAULT 1,
  environment VARCHAR(20) NOT NULL DEFAULT 'INDOOR',
  layouts JSON NULL,
  facilities JSON NULL,
  event_categories JSON NULL,
  hourly_rate DECIMAL(14,2) NOT NULL DEFAULT 0,
  half_day_rate DECIMAL(14,2) NOT NULL DEFAULT 0,
  full_day_rate DECIMAL(14,2) NOT NULL DEFAULT 0,
  minimum_booking_hours DECIMAL(5,2) NOT NULL DEFAULT 1,
  operating_hours JSON NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
  approval_status VARCHAR(40) NOT NULL DEFAULT 'PENDING_OWNER_APPROVAL',
  created_by INT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_event_space_property_code (property_id, space_code),
  CONSTRAINT fk_event_space_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS event_bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  booking_code VARCHAR(60) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  event_space_id INT NOT NULL,
  customer_name VARCHAR(191) NOT NULL,
  organisation_name VARCHAR(191) NULL,
  customer_email VARCHAR(191) NULL,
  customer_phone VARCHAR(60) NULL,
  event_name VARCHAR(191) NOT NULL,
  event_category VARCHAR(100) NULL,
  expected_attendance INT NULL,
  event_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  setup_start_time TIME NULL,
  cleanup_end_time TIME NULL,
  quoted_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  agreed_amount DECIMAL(14,2) NULL,
  deposit_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  paid_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  outstanding_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  special_requirements TEXT NULL,
  notes TEXT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'ENQUIRY',
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_event_bookings_space_window (event_space_id, event_date, status, start_time, end_time),
  CONSTRAINT fk_event_booking_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_event_booking_space FOREIGN KEY (event_space_id) REFERENCES event_spaces(id) ON DELETE CASCADE
);

ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS event_space_id INT NULL;
ALTER TABLE media_assets MODIFY COLUMN entity_type ENUM(
  'PROPERTY', 'APARTMENT', 'INTERNAL_SPACE', 'PROPERTY_AMENITY', 'APARTMENT_AMENITY', 'EVENT_SPACE'
) NOT NULL;
ALTER TABLE media_assets ADD CONSTRAINT fk_media_assets_event_space
  FOREIGN KEY (event_space_id) REFERENCES event_spaces(id) ON DELETE CASCADE;
CREATE INDEX idx_media_assets_event_space ON media_assets(event_space_id);
