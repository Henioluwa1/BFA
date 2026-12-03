const express = require('express');
const FinancialController = require('./financial.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

router.use(requireAuth);

const allowedRoles = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const overviewRoles = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'STAFF', 'RECEPTIONIST', 'AGENT'];
const writeRoles = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const approveRoles = ['ADMIN', 'OWNER'];

// Overview & High-level KPIs (Staff/Receptionist/Agent receive strictly personal attribution)
router.get('/overview', requireRoles(...overviewRoles), FinancialController.getOverview);
router.get('/my-contribution', requireRoles(...overviewRoles), FinancialController.getMyContribution);
router.get('/staff-options', requireRoles(...allowedRoles), FinancialController.getStaffOptions);

// Auditable Reservation Attribution, History & Controlled Transfer Workflows
router.get('/reservations/:reservationId/attribution', requireRoles(...overviewRoles), FinancialController.getReservationAttribution);
router.post('/reservations/:reservationId/attribution/transfer-requests', requireRoles(...writeRoles), FinancialController.requestAttributionTransfer);
router.get('/attribution/transfer-requests', requireRoles(...allowedRoles), FinancialController.listAttributionTransferRequests);
router.post('/attribution/transfer-requests/:requestId/review', requireRoles(...writeRoles), FinancialController.reviewAttributionTransfer);
router.get('/attribution/unattributed', requireRoles(...allowedRoles), FinancialController.listUnattributedBookings);

// Historical Attribution Review, Evidence Collection & Independent Approval
router.get('/attribution/historical-reviews', requireRoles(...allowedRoles), FinancialController.getHistoricalReviewDashboard);
router.get('/attribution/historical-reviews/:reservationId', requireRoles(...allowedRoles), FinancialController.getHistoricalReviewEvidence);
router.post('/attribution/historical-reviews/:reservationId/start', requireRoles(...writeRoles), FinancialController.startHistoricalInvestigation);
router.post('/attribution/historical-reviews/:reservationId/propose', requireRoles(...writeRoles), FinancialController.submitHistoricalProposal);
router.post('/attribution/historical-reviews/:reservationId/decision', requireRoles(...writeRoles), FinancialController.decideHistoricalProposal);
router.post('/attribution/historical-reviews/:reservationId/close-unattributed', requireRoles(...writeRoles), FinancialController.closeHistoricalUnattributed);

// General / Subledger Entries
router.get('/ledger', requireRoles(...allowedRoles), FinancialController.getLedger);

// Authoritative Double-Entry Financial Statements
router.get('/income-statement', requireRoles(...allowedRoles), FinancialController.getIncomeStatement);
router.get('/balance-sheet', requireRoles(...allowedRoles), FinancialController.getBalanceSheet);
router.get('/cash-flow', requireRoles(...allowedRoles), FinancialController.getCashFlowStatement);
router.get('/receivables', requireRoles(...allowedRoles), FinancialController.getReceivables);
router.get('/refunds-reconciliation', requireRoles(...allowedRoles), FinancialController.getRefundsReconciliation);

// Stage 3.0 Financial Control, Revenue, Reconciliation, AP/AR, Budgets & Reports
router.get('/stage30/revenue', requireRoles(...allowedRoles), FinancialController.getStage30Revenue);
router.get('/stage30/reconciliations', requireRoles(...allowedRoles), FinancialController.listStage30Reconciliations);
router.post('/stage30/reconciliations/:paymentId/reconcile', requireRoles(...writeRoles), FinancialController.reconcileStage30Payment);
router.post('/stage30/reconciliations/:paymentId/resolve', requireRoles(...writeRoles), FinancialController.resolveStage30Discrepancy);
router.get('/stage30/receivables', requireRoles(...allowedRoles), FinancialController.getStage30Receivables);
router.get('/stage30/payables', requireRoles(...allowedRoles), FinancialController.listStage30Payables);
router.post('/stage30/payables/:invoiceId/pay', requireRoles(...writeRoles), FinancialController.payStage30Invoice);
router.get('/stage30/cash-flow', requireRoles(...allowedRoles), FinancialController.getStage30CashFlow);
router.get('/stage30/property-pnl', requireRoles(...allowedRoles), FinancialController.getStage30PropertyPnL);
router.get('/stage30/budgets', requireRoles(...allowedRoles), FinancialController.listStage30Budgets);
router.post('/stage30/budgets', requireRoles(...writeRoles), FinancialController.createStage30Budget);
router.post('/stage30/budgets/:budgetId/review', requireRoles(...approveRoles), FinancialController.reviewStage30Budget);
router.post('/stage30/budgets/:budgetId/revise', requireRoles('ADMIN'), FinancialController.reviseStage30Budget);
router.get('/stage30/reports', requireRoles(...allowedRoles), FinancialController.getStage30Report);
router.get('/stage30/reports/export', requireRoles(...allowedRoles), FinancialController.exportStage30Report);

module.exports = router;
