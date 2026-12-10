# BFA Backend Failure Classification — 9 December 2026

## Run evidence

- Isolated PostgreSQL database: `bfa_system_test_full_dec09_db` (local WSL PostgreSQL only).
- Migrations applied by Jest global setup: **58/58**.
- Previous complete backend Jest run: **76 passed, 47 failed suites (123 total); 1,046 passed and 270 failed tests (1,316 total)**.
- Latest complete backend Jest run on 9 December: **81 passed, 43 failed suites (124 total); 1,111 passed and 255 failed tests (1,366 total)**. Log: `%TEMP%\bfa_full_suite_remediation_final_dec09.log`.
- Compared with the immediately preceding 276-failure run, this rerun has **4 fewer failed suites and 21 fewer failed tests**.
- `subledgerPostingBridge.test.js` passed **23/23** inside the complete run. The later isolated rerun recorded in the initial classification passed 22/23 with an unexplained 403. A subsequent current-checkout isolated rerun passed **23/23**, including Owner void and reversal assertions; the 403 was not reproducible.

The latest 255 failed tests are assigned to one dominant suite-level class below. A mixed suite may contain more than one underlying cause; suite counts are not a claim that every test in that suite has an identical root cause. The preceding 276-failure run exposed 15 newly failing / 9 recovered cases. The apartment CRUD cases used an ADMIN token against Manager-only endpoints; the tests now use a test-owned Manager property and explicit receptionist assignment. The publication failures exposed a missing parent `approval_status` projection, which has been repaired. Focused and full-suite reruns passed those repaired suites.

## A. Test environment, database dialect, and harness — 35 tests

These tests use MySQL/MariaDB functions or metadata against the PostgreSQL runner, or exercise a missing MySQL migration service. The current local PostgreSQL path works from WSL; it is not reachable from Windows Jest through loopback.

| Failed tests | Suite | Observed issue |
|---:|---|---|
| 1 | `securityRemediation.test.js` | MySQL `DATABASE()` function is unavailable in PostgreSQL. |
| 9 | `migrationInfrastructureHardening.test.js` | Migration tests attempt a MariaDB/MySQL root connection and advisory-lock behavior without that service. |
| 5 | `migration024PaymentStatus.test.js` | Uses MySQL `SHOW COLUMNS`/metadata SQL; one case also depends on a missing reservation fixture. |
| 5 | `staffOperationsAndReadinessPriorityD.test.js` | Uses `UNIX_TIMESTAMP()` and MySQL schema helpers. |
| 1 | `maintenancePackageADispatch.test.js` | MySQL `ON DUPLICATE` syntax is sent to PostgreSQL. |
| 2 | `maintenancePackageBStorage.test.js` | PostgreSQL rejects MySQL-style migration SQL. |
| 5 | `chatFoundation.test.js` | Expects MySQL engine metadata and numeric booleans; PostgreSQL schema/types differ. |
| 1 | `phase12_production_readiness.test.js` | Migration/index inspection SQL has a PostgreSQL syntax error near `FROM`. |
| 6 | `pricingAndQuoteIntegrityPriorityC.test.js` | Test SQL contains double-quoted email text, parsed by PostgreSQL as an identifier. |

## B. Authorization, role policy, and workflow expectation divergence — 61 tests

These failures require a case-by-case comparison with BFA authority rules. Some assertions expect `MANAGER` or `SUPER_ADMIN` financial or approval access that the current policy denies. Some tests expect a denial but receive success; those remain potential access-control defects until checked against the exact route and record scope. No authorization was loosened to fit the tests.

| Failed tests | Suite | Observed issue |
|---:|---|---|
| 9 | `accountingFoundation.test.js` | Manual journal flows receive 403 under current financial-role controls; tests include older role assumptions. |
| 4 | `phase78Hardening.test.js` | Workflow calls expected to succeed receive 403; role/capability fixture needs policy reconciliation. |
| 18 | `leaveApprovalAuthorizationDEF_B11.test.js` | Leave submission/approval workflows frequently return 500 where tests expect created requests; authority scenarios also require reconciliation. |
| 3 | `securityRemediationAndRoleBoundaries.test.js` | Financial/role cases expect 200 but receive 403. |
| 4 | `reportsSecurityAndReconciliation.test.js` | Tests explicitly expect property-assigned MANAGER financial report access; this conflicts with the current financial visibility policy. |
| 1 | `stage30FinancialControl.test.js` | Financial control role-boundary expectation differs from the current implementation. |
| 8 | `financial.test.js` | Mix of absent fixture records and status/permission expectations in financial endpoints. |
| 3 | `financialSubledgerBridgeAndRevenue.test.js` | Expects `APPROVED` while the API returns `RECORDED`; reconcile state transition contract. |
| 2 | `financialStatementsAndReports.test.js` | Financial statement endpoints return 403 for test roles. |
| 1 | `accessGovernanceAuthorization.test.js` | Test expects access to capability/override data and receives a denial. |
| 4 | `accessControl.test.js` | Capability hierarchy workflow expects success but receives 403. |
| 4 | `phase2Remediation.test.js` | Source-level financial deep-link assertions fail; frontend route contract needs review. |

## C. Fixtures, data isolation, PostgreSQL types, and test assumptions — 133 tests

The dominant evidence is missing hard-coded rows, cross-suite mutable records, invalid fixture references, unseeded users, PostgreSQL boolean/numeric representation, or dependent setup that continues after a fixture fails.

| Failed tests | Suite | Observed issue |
|---:|---|---|
| 1 | `checkInReadinessSafety.test.js` | A setup failure plus PostgreSQL boolean expectation (`true` versus `1`). |
| 1 | `ticketingSlaAndPerformance.test.js` | Expected at least one assigned item; fixture query returned none. |
| 35 | `chatService.test.js` | Setup expects `maintenance@bfa.com`, absent from deterministic seed; PostgreSQL array binding also fails integer parsing. |
| 6 | `workforceAndPropertyMedia.test.js` | Employee/media fixture creation returns 500. |
| 2 | `maintenancePackageCAndD.test.js` | Cleanup conflicts with employee foreign keys; apartment status fixture does not match expected state. |
| 23 | `employees.test.js` | Employee creation workflows return 500; fixture/schema expectations need isolation and root-cause review. |
| 6 | `kioskSecurityAndGeofenceRemediation.test.js` | Numeric boolean assertions differ from PostgreSQL booleans. |
| 1 | `bookingLifecycleAndVerification.test.js` | Proof-upload validation case fails under the PostgreSQL-backed test setup. |
| 3 | `dataIntegrity.test.js` | Blocked-period lifecycle requests return unexpected statuses against the shared PostgreSQL fixtures. |
| 4 | `frontDeskAssignment.test.js` | Reservation creation returns 500, so dependent assignment assertions do not run. |
| 4 | `databaseGuardAndIntegration.test.js` | Foreign-key test inserts a payment with a nonexistent reservation. |
| 5 | `maintenance.test.js` | Numeric boolean expectations differ from PostgreSQL booleans. |
| 2 | `domain2PropertiesPg.test.js` | Hard-coded property count and property-scope assertion do not match the migrated DB/assignment behavior. |
| 1 | `domain3ReservationsPg.test.js` | Test assumes reservation ID 1 exists; it does not on a clean database. |
| 2 | `domain4PaymentsAnd5AccountingPg.test.js` | Payment fixture violates reservation foreign key; chart-of-accounts count expectation is stale. |
| 4 | `inspections.test.js` | Linked reservation lookup returns 404 because the fixture reservation is absent/inconsistent. |
| 1 | `guests.test.js` | Duplicate guest detection request returns 500. |
| 32 | `operationsManagerPropertyScopeRemediation.test.js` | Reservation creation setup fails and later history inserts use a null reservation ID; focused standalone coverage had passed on a separate database. |

## D. Application and integration behavior requiring remediation — 26 tests

These failures are not explained solely by the database engine. They need direct service/route reproduction and regression coverage.

| Failed tests | Suite | Observed issue |
|---:|---|---|
| 11 | `assistant.test.js` | Consequential action proposal returns `ERROR` instead of `CONFIRMATION_REQUIRED`; subsequent confirmation/replay/cancellation cases fail. |
| 9 | `automationEngine.test.js` | Multiple automation requests return 500; inspect action parsing, database access and workflow calls. |
| 4 | `communications.test.js` | Draft, submit, approve and send workflow requests return 500. |
| 2 | `analytics.test.js` | Analytics requests return 500. |

## Current class totals

The latest dominant classification totals are **35 environment/dialect/harness test failures**, **61 authorization/workflow expectation failures**, **133 fixture/data-isolation/PostgreSQL type failures**, and **26 application/integration behavior failures** (255 total). Suite-level setup errors are described under their affected suites and are included in the failed-test totals where Jest reports dependent tests as failed.

## Current interpretation

- The initial Windows-side PostgreSQL connection failure and migration bootstrap are resolved for WSL-based local Jest. No production or Aiven database was used.
- The complete suite is **not passing**: the latest run has 255 failing tests. The lower-role financial dashboard cases now assert personal-only attribution, and the MANAGER/SUPER_ADMIN company-financial denials are covered. Remaining priorities include assistant confirmation, chat/communications and automation failures, employee/leave/front-desk failures, and MySQL-only test harness dependencies.
