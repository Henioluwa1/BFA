const FinancialService = require('./financial.service');
const FinancialAttributionService = require('./financialAttribution.service');
const HistoricalAttributionReviewService = require('./historicalAttributionReview.service');
const AccountingService = require('../accounting/accounting.service');
const Stage30ControlService = require('./stage30Control.service');
const ApiResponse = require('../../utils/apiResponse');

class FinancialController {
  static async getOverview(req, res, next) {
    try {
      const overview = await FinancialService.getOverview({
        propertyId: req.query.propertyId,
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
        staffUserId: req.query.staffUserId,
        user: req.user,
      });

      return ApiResponse.success(res, {
        message: 'Financial metrics and overview retrieved successfully',
        data: overview,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getMyContribution(req, res, next) {
    try {
      FinancialAttributionService.assertNotSuperAdmin(req.user, 'view personal financial contribution');
      const targetUser = {
        id: req.user.id,
        name: req.user.name,
        role: String(req.user.role || '').toUpperCase(),
        agent_id: req.user.agentId || null,
      };
      const contrib = await FinancialAttributionService.getUserContribution({
        targetUser,
        propertyId: null,
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
      });
      return ApiResponse.success(res, {
        message: 'Personal financial contribution retrieved successfully',
        data: {
          scope: 'PERSONAL',
          isPersonalView: true,
          employee: { userId: req.user.id, name: req.user.name, role: targetUser.role },
          period: contrib.period,
          kpis: { ...contrib.kpis, currency: 'NGN' },
          monthlyTrends: contrib.monthlyTrends,
          attributableBookings: contrib.attributableBookings,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  static async getStaffOptions(req, res, next) {
    try {
      const options = await FinancialAttributionService.getStaffOptions(req.user, {
        propertyId: req.query.propertyId,
      });
      return ApiResponse.success(res, {
        message: 'Authorized staff filter options retrieved successfully',
        data: options,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getReservationAttribution(req, res, next) {
    try {
      const data = await FinancialAttributionService.getReservationAttributionDetails(req.params.reservationId, req.user);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  }

  static async requestAttributionTransfer(req, res, next) {
    try {
      const data = await FinancialAttributionService.requestAttributionTransfer(
        req.params.reservationId,
        req.body,
        req.user,
        req
      );
      return ApiResponse.success(res, { statusCode: 201, message: 'Attribution transfer request submitted.', data });
    } catch (err) {
      next(err);
    }
  }

  static async listAttributionTransferRequests(req, res, next) {
    try {
      const data = await FinancialAttributionService.listTransferRequests(req.user, req.query);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  }

  static async reviewAttributionTransfer(req, res, next) {
    try {
      const data = await FinancialAttributionService.reviewAttributionTransfer(
        req.params.requestId,
        req.body,
        req.user,
        req
      );
      return ApiResponse.success(res, { message: 'Attribution transfer request reviewed.', data });
    } catch (err) {
      next(err);
    }
  }

  static async listUnattributedBookings(req, res, next) {
    try {
      const data = await FinancialAttributionService.listUnattributedReservations(req.user, req.query);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  }

  // ── Historical Attribution Review & Independent Approval ─────────────────
  static async getHistoricalReviewDashboard(req, res, next) {
    try {
      const data = await HistoricalAttributionReviewService.getReviewDashboard(req.user, req.query);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  }

  static async getHistoricalReviewEvidence(req, res, next) {
    try {
      const data = await HistoricalAttributionReviewService.getReviewEvidence(req.params.reservationId, req.user);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  }

  static async startHistoricalInvestigation(req, res, next) {
    try {
      const data = await HistoricalAttributionReviewService.startInvestigation(req.params.reservationId, req.user, req);
      return ApiResponse.success(res, { message: 'Investigation started.', data });
    } catch (err) {
      next(err);
    }
  }

  static async submitHistoricalProposal(req, res, next) {
    try {
      const data = await HistoricalAttributionReviewService.submitCorrectionProposal(
        req.params.reservationId,
        req.body,
        req.user,
        req
      );
      return ApiResponse.success(res, { message: 'Correction proposal submitted for independent approval.', data });
    } catch (err) {
      next(err);
    }
  }

  static async decideHistoricalProposal(req, res, next) {
    try {
      const data = await HistoricalAttributionReviewService.reviewCorrectionProposal(
        req.params.reservationId,
        req.body,
        req.user,
        req
      );
      return ApiResponse.success(res, { message: 'Historical attribution proposal reviewed.', data });
    } catch (err) {
      next(err);
    }
  }

  static async closeHistoricalUnattributed(req, res, next) {
    try {
      const data = await HistoricalAttributionReviewService.closeWithoutAttribution(
        req.params.reservationId,
        req.body,
        req.user,
        req
      );
      return ApiResponse.success(res, { message: 'Booking closed without attribution.', data });
    } catch (err) {
      next(err);
    }
  }

  static async getLedger(req, res, next) {
    try {
      const ledger = await FinancialService.getLedger({
        propertyId: req.query.propertyId,
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
        type: req.query.type,
        status: req.query.status,
        page: req.query.page,
        pageSize: req.query.pageSize,
        user: req.user,
      });

      return ApiResponse.success(res, {
        message: 'Financial ledger entries retrieved successfully',
        data: ledger,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getIncomeStatement(req, res, next) {
    try {
      const statement = await AccountingService.getIncomeStatement(req.query, req.user);
      return ApiResponse.success(res, {
        message: 'Income statement retrieved successfully',
        data: statement,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getBalanceSheet(req, res, next) {
    try {
      const statement = await AccountingService.getBalanceSheet(req.query, req.user);
      return ApiResponse.success(res, {
        message: 'Balance sheet retrieved successfully',
        data: statement,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getCashFlowStatement(req, res, next) {
    try {
      const statement = await AccountingService.getCashFlowStatement(req.query, req.user);
      return ApiResponse.success(res, {
        message: 'Cash flow statement retrieved successfully',
        data: statement,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getReceivables(req, res, next) {
    try {
      const report = await AccountingService.getReceivablesReport(req.query, req.user);
      return ApiResponse.success(res, {
        message: 'Receivables and outstanding balances retrieved successfully',
        data: report,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getRefundsReconciliation(req, res, next) {
    try {
      const report = await AccountingService.getRefundsReconciliationReport(req.query, req.user);
      return ApiResponse.success(res, {
        message: 'Refunds reconciliation report retrieved successfully',
        data: report,
      });
    } catch (err) {
      next(err);
    }
  }

  // ── Stage 3.0 Financial Management, Accounting & Revenue Control ─────────
  static async getStage30Revenue(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.getRevenueControl(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async listStage30Reconciliations(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.listReconciliations(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async reconcileStage30Payment(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.reconcilePayment(req.params.paymentId, req.body, req.user, req) }); } catch (e) { next(e); }
  }
  static async resolveStage30Discrepancy(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.resolveDiscrepancy(req.params.paymentId, req.body, req.user, req) }); } catch (e) { next(e); }
  }
  static async getStage30Receivables(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.getReceivablesAgeing(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async listStage30Payables(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.listPayables(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async payStage30Invoice(req, res, next) {
    try { return ApiResponse.success(res, { statusCode: 201, data: await Stage30ControlService.recordInvoicePayment(req.params.invoiceId, req.body, req.user, req) }); } catch (e) { next(e); }
  }
  static async getStage30CashFlow(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.getCashFlowStatement(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getStage30PropertyPnL(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.getPropertyPnL(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async listStage30Budgets(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.listBudgets(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async createStage30Budget(req, res, next) {
    try { return ApiResponse.success(res, { statusCode: 201, data: await Stage30ControlService.createBudget(req.body, req.user, req) }); } catch (e) { next(e); }
  }
  static async reviewStage30Budget(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.reviewBudget(req.params.budgetId, req.body, req.user, req) }); } catch (e) { next(e); }
  }
  static async reviseStage30Budget(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.reviseBudget(req.params.budgetId, req.body, req.user, req) }); } catch (e) { next(e); }
  }
  static async getStage30Report(req, res, next) {
    try { return ApiResponse.success(res, { data: await Stage30ControlService.generateFinancialReport(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async exportStage30Report(req, res, next) {
    try {
      const out = await Stage30ControlService.exportFinancialReport(req.query, req.user, req);
      const { buildContentDisposition } = require('../../core/utils/downloadFilename');
      res.setHeader('Content-Type', out.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition(out.filename, false));
      return res.status(200).send(out.buffer);
    } catch (e) {
      next(e);
    }
  }
}

module.exports = FinancialController;
