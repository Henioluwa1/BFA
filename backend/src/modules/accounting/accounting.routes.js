const express = require('express');
const AccountingController = require('./accounting.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');
const requireCapability = require('../../core/middleware/requireCapability');

const router = express.Router();

router.use(requireAuth);

const viewRoles = ['OWNER', 'ADMIN', 'MANAGER'];
const postingViewRoles = ['OWNER', 'ADMIN', 'MANAGER', 'STAFF'];
const coaManageRoles = ['ADMIN'];
const periodManageRoles = ['ADMIN'];
const journalCreateRoles = ['OWNER', 'ADMIN', 'MANAGER'];
const journalApprovalRoles = ['OWNER', 'ADMIN'];
const journalPostingRoles = ['OWNER', 'ADMIN'];
const journalReversalRoles = ['OWNER', 'ADMIN'];

/* =========================================================================
 * 1. CHART OF ACCOUNTS
 * ========================================================================= */
router.get('/accounts', requireRoles(...viewRoles), AccountingController.listAccounts);
router.get('/accounts/:id', requireRoles(...viewRoles), AccountingController.getAccountById);
router.post(
  '/accounts',
  requireRoles(...coaManageRoles),
  requireCapability('ACCOUNTING_COA_MANAGE'),
  AccountingController.createAccount
);
router.put(
  '/accounts/:id',
  requireRoles(...coaManageRoles),
  requireCapability('ACCOUNTING_COA_MANAGE'),
  AccountingController.updateAccount
);

/* =========================================================================
 * 2. ACCOUNTING PERIODS
 * ========================================================================= */
router.get('/periods', requireRoles(...viewRoles), AccountingController.listPeriods);
router.get('/periods/:id', requireRoles(...viewRoles), AccountingController.getPeriodById);
router.post(
  '/periods',
  requireRoles(...periodManageRoles),
  requireCapability('ACCOUNTING_PERIOD_MANAGE'),
  AccountingController.createPeriod
);
router.post(
  '/periods/:id/close',
  requireRoles(...periodManageRoles),
  requireCapability('ACCOUNTING_PERIOD_MANAGE'),
  AccountingController.closePeriod
);
router.post(
  '/periods/:id/reopen',
  requireRoles(...periodManageRoles),
  requireCapability('ACCOUNTING_PERIOD_MANAGE'),
  AccountingController.reopenPeriod
);

/* =========================================================================
 * 3. JOURNAL ENTRIES
 * ========================================================================= */
router.get('/journals', requireRoles(...viewRoles), AccountingController.listJournals);
router.get('/journals/:id', requireRoles(...viewRoles), AccountingController.getJournalById);
router.post(
  '/journals',
  requireRoles(...journalCreateRoles),
  requireCapability('ACCOUNTING_JOURNAL_CREATE'),
  AccountingController.createJournal
);
router.put(
  '/journals/:id',
  requireRoles(...journalCreateRoles),
  requireCapability('ACCOUNTING_JOURNAL_CREATE'),
  AccountingController.updateDraftJournal
);
router.post(
  '/journals/:id/submit',
  requireRoles(...journalCreateRoles),
  requireCapability('ACCOUNTING_JOURNAL_CREATE'),
  AccountingController.submitJournal
);
router.post(
  '/journals/:id/approve',
  requireRoles(...journalApprovalRoles),
  requireCapability('ACCOUNTING_JOURNAL_APPROVE'),
  AccountingController.approveJournal
);
router.post(
  '/journals/:id/reject',
  requireRoles(...journalApprovalRoles),
  requireCapability('ACCOUNTING_JOURNAL_APPROVE'),
  AccountingController.rejectJournal
);
router.post(
  '/journals/:id/post',
  requireRoles(...journalPostingRoles),
  requireCapability('ACCOUNTING_JOURNAL_POST'),
  AccountingController.postJournal
);
router.post(
  '/journals/:id/reverse',
  requireRoles(...journalReversalRoles),
  requireCapability('ACCOUNTING_JOURNAL_REVERSE'),
  AccountingController.reverseJournal
);

/* =========================================================================
 * 4. GENERAL LEDGER & TRIAL BALANCE
 * ========================================================================= */
router.get('/ledger', requireRoles(...viewRoles), AccountingController.listLedger);
router.get('/trial-balance-summary', requireRoles(...viewRoles), AccountingController.getTrialBalanceSummary);
router.get('/reports/income-statement', requireRoles(...viewRoles), AccountingController.getIncomeStatement);
router.get('/reports/balance-sheet', requireRoles(...viewRoles), AccountingController.getBalanceSheet);
router.get('/reports/cash-flow', requireRoles(...viewRoles), AccountingController.getCashFlowStatement);
router.get('/reports/receivables', requireRoles(...viewRoles), AccountingController.getReceivablesReport);
router.get('/reports/refunds-reconciliation', requireRoles(...viewRoles), AccountingController.getRefundsReconciliationReport);

/* =========================================================================
 * 5. SUBLEDGER POSTING BRIDGES, OUTBOX & EXCEPTION RESOLUTION
 * ========================================================================= */
router.post(
  '/night-audit',
  requireRoles('ADMIN'),
  requireCapability('ACCOUNTING_SUBLEDGER_POST'),
  AccountingController.runNightAudit
);

router.get('/posting-records', requireRoles(...postingViewRoles), AccountingController.listPostingRecords);
router.post(
  '/posting-records/:id/retry',
  requireRoles('ADMIN'),
  requireCapability('ACCOUNTING_SUBLEDGER_POST'),
  AccountingController.retryPostingRecord
);

router.get('/posting-exceptions', requireRoles(...postingViewRoles), AccountingController.listPostingExceptions);
router.post(
  '/posting-exceptions/:id/resolve',
  requireRoles('ADMIN'),
  requireCapability('ACCOUNTING_EXCEPTION_RESOLVE'),
  AccountingController.resolvePostingException
);

router.get('/reconcile', requireRoles(...viewRoles), AccountingController.reconcileSubledger);
router.post(
  '/sync-expenses',
  requireRoles('ADMIN'),
  requireCapability('ACCOUNTING_SUBLEDGER_POST'),
  AccountingController.syncUnpostedExpenses
);

router.get('/account-mappings', requireRoles(...viewRoles), AccountingController.listAccountMappings);
router.put(
  '/account-mappings/:key',
  requireRoles('ADMIN'),
  requireCapability('ACCOUNTING_COA_MANAGE'),
  AccountingController.updateAccountMapping
);

/* =========================================================================
 * 6. STAGE 3.1 ACCOUNTING OPERATIONS, OPENING BALANCES & RECONCILIATION
 * ========================================================================= */
const stage31ViewRoles = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
router.get('/stage31/readiness', requireRoles(...stage31ViewRoles), AccountingController.getReadiness);
router.post('/stage31/historical-reconciliation/scan', requireRoles('ADMIN'), AccountingController.runHistoricalScan);
router.get('/stage31/historical-reconciliation', requireRoles(...stage31ViewRoles), AccountingController.listHistoricalItems);
router.post('/stage31/historical-reconciliation/:id/review', requireRoles('ADMIN', 'OWNER'), AccountingController.reviewHistoricalItem);
router.get('/stage31/opening-balances', requireRoles(...stage31ViewRoles), AccountingController.listOpeningBalances);
router.post('/stage31/opening-balances', requireRoles('ADMIN'), AccountingController.createOpeningBalance);
router.post('/stage31/opening-balances/:id/submit', requireRoles('ADMIN'), AccountingController.submitOpeningBalance);
router.post('/stage31/opening-balances/:id/review', requireRoles('ADMIN', 'OWNER'), AccountingController.reviewOpeningBalance);
router.post('/stage31/opening-balances/:id/post', requireRoles('ADMIN'), AccountingController.postOpeningBalance);
router.post('/stage31/subledger-reconciliation/run', requireRoles(...stage31ViewRoles), AccountingController.runSubledgerReconciliation);
router.post('/stage31/post/supplier-invoice/:id', requireRoles('ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'), AccountingController.postSupplierInvoice);
router.post('/stage31/post/supplier-payment/:id', requireRoles('ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'), AccountingController.postSupplierPayment);
router.post('/stage31/post/inventory-consumption/:id', requireRoles('ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'), AccountingController.postInventoryConsumption);

/* =========================================================================
 * 7. STAGE 3.2 FINANCIAL CLOSE, ADJUSTMENTS & TAX COMPLIANCE
 * ========================================================================= */
router.get('/stage32/close-dashboard', requireRoles(...stage31ViewRoles), AccountingController.getCloseDashboard);
router.post('/stage32/periods/:id/pre-close', requireRoles('ADMIN'), AccountingController.runPreCloseValidation);
router.post('/stage32/periods/:id/close', requireRoles('ADMIN'), AccountingController.closePeriodStage32);
router.post('/stage32/periods/:id/reopen', requireRoles('ADMIN'), AccountingController.reopenPeriodStage32);
router.post('/stage32/adjustments', requireRoles('ADMIN'), AccountingController.createAdjustmentJournal);
router.get('/stage32/tax-configs', requireRoles(...stage31ViewRoles), AccountingController.listTaxConfigs);
router.post('/stage32/tax-configs', requireRoles('ADMIN'), AccountingController.upsertTaxConfig);
router.get('/stage32/tax-summary', requireRoles(...stage31ViewRoles), AccountingController.getTaxSummary);

module.exports = router;
