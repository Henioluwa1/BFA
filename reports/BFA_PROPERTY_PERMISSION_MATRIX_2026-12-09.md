# BFA Property Permission Matrix

Review date: 9 December 2026
Scope: property upload, scoped assignment, review, publication and existing-property operations.

## Intended permissions

Legend: **Allow** means role and property scope both permit the action. **Scoped** means only assigned properties (or a Manager's own newly created draft) are available. **No** means the API must deny the action. **Conditional** means workflow state and assignment must also pass.

| Action | MANAGER | OWNER | ADMIN | OPERATIONS_MANAGER | SUPER_ADMIN | RECEPTIONIST / STAFF / AGENT |
|---|---|---|---|---|---|---|
| Create a property record | Allow | No | No | No | No | No |
| Upload property onboarding media | Allow, own draft | No | No | No, for a new draft | No | No |
| Add property amenities during onboarding | Allow, own draft | No | No | No, for a new draft | No | No |
| Add apartments during onboarding | Allow, own draft | No | No | No, for a new draft | No | No |
| Edit property information | Scoped; returned drafts and eligible content updates | No | No | Scoped; eligible existing-property operations | No | No |
| Submit onboarding for review | Allow, own assigned/created draft | No | No | No | No | No |
| Submit existing property changes | Scoped, workflow permitting | No | No | Scoped, workflow permitting | No | No |
| View property / submission | Scoped | Scoped | Oversight scope | Scoped | Read-only oversight scope | Scoped read access where provided |
| Request corrections / additional action | No | Conditional review action | Request changes only | Conditional review action | No | No |
| Correct and resubmit | Allow, own submission | No | No | No for new onboarding | No | No |
| Approve / reject | No | Owner approval stage | No | Operations Manager stage | No | No |
| Publish | No | Conditional after required approvals | Conditional after required approvals | Conditional after required approvals | No | No |
| Manage existing assigned property details, apartments, amenities, media | Scoped operational edits | Review/oversight only | Assignment and oversight administration | Scoped operational edits | Monitoring/read only | Read/operational actions only where separately authorized |
| Manage user-to-property assignments | No | No | Allow | No | No | No |

Role checks do not grant access by themselves. Property scope is checked in the service layer for property and submission operations. ADMIN and SUPER_ADMIN retain broad read visibility for oversight; SUPER_ADMIN is excluded from business review and publication actions. ADMIN can request corrections but cannot approve or reject.

## Verification completed

- Direct property creation, draft edit, onboarding submission, direct ACTIVE-status bypass, and apartment-create role/scope controls are exercised for all eight roles in `backend/tests/propertyUploadAuthority.test.js`.
- Property media route is exercised against disallowed roles; Operations Manager is separately tested against a newly created, unassigned onboarding draft. A Manager reaches the upload service and is then stopped by required media/payload validation.
- An unapproved draft is asserted absent from `/api/v1/public/properties`.
- Assignment grant/revoke is tested using ADMIN and a dedicated scoped Manager. The Manager sees the assigned property, loses access after revocation, and retains the original primary property.
- Owner → Operations Manager approval sequencing and publication gating are covered by `backend/tests/propertyGovernanceAndDualReview.test.js`.
- Verification: `propertyUploadAuthority.test.js` **50/50 passed**; `properties.test.js` **9/9 passed**; `propertyGovernanceAndDualReview.test.js` **9/9 passed** on the isolated loopback PostgreSQL database `bfa_system_test_full_dec09_db` (58/58 migrations applied).

## Limits and decisions

- Role access to broader operational data such as reservations and front desk work is governed by those modules' own permission policies; this matrix covers property records and onboarding-related mutations.
- Production property records and assignment links were inspected in a read-only transaction. The three legacy hardcoded listings match unique records; their actual states and assignment gaps are documented in the defect register. The live public portal was not changed or redeployed.
- End-to-end onboarding with real media/document uploads, every reviewer response path, and all-role browser testing remain open; tests verify API role boundaries and the existing dual-review flow.
