ALTER TABLE properties ADD COLUMN IF NOT EXISTS allow_combined_space_booking TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS event_booking_groups (
  id INT AUTO_INCREMENT PRIMARY KEY,
  booking_code VARCHAR(60) NOT NULL UNIQUE,
  property_id INT NOT NULL,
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
  status VARCHAR(30) NOT NULL DEFAULT 'ENQUIRY',
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_event_booking_groups_property (property_id),
  CONSTRAINT fk_event_booking_group_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
);

ALTER TABLE event_bookings ADD COLUMN IF NOT EXISTS booking_group_id INT NULL;
ALTER TABLE event_bookings ADD CONSTRAINT fk_event_booking_group
  FOREIGN KEY (booking_group_id) REFERENCES event_booking_groups(id) ON DELETE CASCADE;
CREATE INDEX idx_event_bookings_group ON event_bookings(booking_group_id);
