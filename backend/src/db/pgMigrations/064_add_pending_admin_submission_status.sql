-- Owner approval can route a submission through the optional Administrator stage.
-- Keep the deployed PostgreSQL constraint aligned with the review state machine.

ALTER TABLE property_submissions
  DROP CONSTRAINT IF EXISTS property_submissions_status_check;

ALTER TABLE property_submissions
  ADD CONSTRAINT property_submissions_status_check CHECK (
    status IN (
      'DRAFT',
      'SUBMITTED',
      'PENDING_OWNER_APPROVAL',
      'PENDING_ADMIN_APPROVAL',
      'PENDING_OPS_APPROVAL',
      'UNDER_REVIEW',
      'CHANGES_REQUESTED',
      'REJECTED',
      'APPROVED',
      'PUBLISHED',
      'UNPUBLISHED'
    )
  );
