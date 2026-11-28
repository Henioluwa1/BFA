-- Migration: 046_client_booking_details_integration.sql
-- Description: Persist complete structured client booking form details on reservations
--              (guests_count, estimated_arrival_time, booking_details JSONB, emergency contacts)
--              so every submitted client preference, conditional answer, and instruction
--              is available across Claim Desk, Booking Details, and Check-In Dossier.

ALTER TABLE reservations ADD COLUMN IF NOT EXISTS guests_count INT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS estimated_arrival_time VARCHAR(120) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS emergency_contact_name VARCHAR(150) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS emergency_contact_phone VARCHAR(60) NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS booking_details JSONB NULL;

CREATE INDEX IF NOT EXISTS idx_res_booking_details_gin
  ON reservations USING GIN (booking_details)
  WHERE booking_details IS NOT NULL;
