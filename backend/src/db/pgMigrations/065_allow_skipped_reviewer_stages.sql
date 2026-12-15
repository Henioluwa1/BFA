-- Uninitiated Administrator and Operations Manager accounts are explicitly
-- exempted from the workflow. Record those unavailable stages as SKIPPED.

ALTER TABLE property_submissions
  DROP CONSTRAINT IF EXISTS property_submissions_admin_review_status_check;

ALTER TABLE property_submissions
  ADD CONSTRAINT property_submissions_admin_review_status_check CHECK (
    admin_review_status IN ('PENDING', 'APPROVED', 'CHANGES_REQUESTED', 'REJECTED', 'SKIPPED')
  );

ALTER TABLE property_submissions
  DROP CONSTRAINT IF EXISTS property_submissions_ops_review_status_check;

ALTER TABLE property_submissions
  ADD CONSTRAINT property_submissions_ops_review_status_check CHECK (
    ops_review_status IN ('PENDING', 'APPROVED', 'CHANGES_REQUESTED', 'REJECTED', 'SKIPPED')
  );
