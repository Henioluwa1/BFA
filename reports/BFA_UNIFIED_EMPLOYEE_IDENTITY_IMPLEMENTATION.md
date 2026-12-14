# Unified Employee Identity Implementation

**Date:** 2026-12-14 (Africa/Lagos)

## Implemented

- Added shared `EmployeeOnboardingService.createEmployeeAccount` and transactional `provisionWithinTransaction`.
- Owner Staff & Operations account creation now creates the authentication user, employee row, and employee profile together.
- General internal user creation for eligible operational roles uses the same shared service.
- Approved employee onboarding requests now use the same transactional primitive and create the profile row.
- Existing database uniqueness is used for `employees.user_id`, `employee_profiles.employee_id`, `users.email`, employee email, and employee code.
- Owner staff governance now exposes linked employee identity and reconciled account/record/onboarding metrics.
- No permissions were widened and no production data was changed.

## Eligibility

Employee-account provisioning applies to `ADMIN`, `MANAGER`, `OPERATIONS_MANAGER`, `RECEPTIONIST`, and `STAFF`. `OWNER`, `SUPER_ADMIN`, `AGENT`, guests, and property-only identities are not automatically converted into employees.

## Files changed

- `backend/src/modules/employees/employeeOnboarding.service.js`
- `backend/src/modules/ownerOperations/ownerOperations.service.js`
- `backend/src/modules/users/users.service.js`
- `frontend/src/pages/portal/OwnerStaffOperationsPage.jsx`
- `backend/tests/employeeIdentity.test.js`
- `backend/tests/ownerOperations.test.js`
- `reports/BFA_SYSTEM_WIDE_DEFECT_REGISTER.md`

## Integrity and lifecycle

The transaction rolls back if user, employee, or profile creation fails. Password hashes are generated in memory and are never included in audit payloads. Deactivation remains a status change; historical employee, activity, performance, and ID-card records are not deleted. Property assignment remains stored separately on the user and employee rows and does not grant permissions by itself.

## Existing-account reconciliation

No automatic backfill was run. Existing accounts require a read-only reconciliation query joining `users` to `employees` by `employees.user_id`, followed by manual review for ambiguous email/name/property matches. Production reconciliation is intentionally pending database connectivity.

## Verification

- Node syntax checks passed for all three changed backend services.
- `git diff --check` passed.
- Isolated unit tests passed: 2 suites, 9 tests (`employeeIdentity`, `ownerOperations`).
- The full Jest setup remains blocked because the isolated PostgreSQL test database at `127.0.0.1:5432` refused the connection. No database writes or migrations were run.
- Frontend production build passed after the Owner dashboard metric additions.

## Remaining blocker

Run the requested transactional and regression tests once the isolated PostgreSQL test database is available. Then verify duplicate requests, forced profile failure rollback, authentication, scope preservation, and reconciliation counts against real rows.
