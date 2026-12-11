-- Property onboarding media must support property/apartment/internal-space
-- amenities as well as the original property and apartment entities.
-- Migration 032 left its narrower check constraint in place after migration
-- 033 added the broader constraint, so PostgreSQL evaluated both checks.

ALTER TABLE media_assets
  DROP CONSTRAINT IF EXISTS chk_media_assets_entity_type;

ALTER TABLE media_assets
  DROP CONSTRAINT IF EXISTS chk_media_entity_type;

ALTER TABLE media_assets
  DROP CONSTRAINT IF EXISTS media_assets_entity_type_check;

ALTER TABLE media_assets
  ADD CONSTRAINT chk_media_assets_entity_type
  CHECK (entity_type IN (
    'PROPERTY',
    'APARTMENT',
    'INTERNAL_SPACE',
    'PROPERTY_AMENITY',
    'APARTMENT_AMENITY'
  ));
