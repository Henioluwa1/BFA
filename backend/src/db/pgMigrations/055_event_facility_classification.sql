-- Migration 055: Event Facility Classification Support on Apartments/Units
-- Backward-compatible: defaults all existing units to RESIDENTIAL_APARTMENT.

ALTER TABLE apartments
  ADD COLUMN IF NOT EXISTS unit_classification VARCHAR(64) NOT NULL DEFAULT 'RESIDENTIAL_APARTMENT';

ALTER TABLE apartments
  ADD COLUMN IF NOT EXISTS configurations JSONB DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_apartments_unit_classification
  ON apartments (unit_classification);
