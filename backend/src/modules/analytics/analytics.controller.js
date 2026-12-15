const AnalyticsService = require('./analytics.service');
const OperationsAnalyticsService = require('./operationsAnalytics.service');

class AnalyticsController {
  static async getOverview(req, res, next) {
    try {
      const data = await AnalyticsService.getOverview(req.query, req);
      res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getReservations(req, res, next) {
    try {
      const data = await AnalyticsService.getReservations(req.query, req);
      res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getApartments(req, res, next) {
    try {
      const data = await AnalyticsService.getApartments(req.query, req);
      res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getAgents(req, res, next) {
    try {
      const data = await AnalyticsService.getAgents(req.query, req);
      res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getOperations(req, res, next) {
    try {
      const data = await AnalyticsService.getOperations(req.query, req);
      res.status(200).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  // Stage 2.8 Consolidated Operations Analytics
  static async getExecutive(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getExecutiveDashboard(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getPropertyComparison(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getPropertyComparison(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getPropertyPerformanceCandles(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getPropertyPerformanceCandles(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getHousekeeping(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getHousekeepingAnalytics(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getMaintenance(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getMaintenanceAnalytics(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getWorkforce(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getWorkforceAnalytics(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getInventoryProcurement(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getInventoryProcurementAnalytics(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getFinancialCost(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getFinancialCostAnalytics(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getBottlenecks(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getOperationalBottlenecks(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getFrontOffice(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getFrontOfficeDashboard(req.query, req.user) }); } catch (e) { next(e); }
  }
  static async getMyPerformance(req, res, next) {
    try { res.status(200).json({ success: true, data: await OperationsAnalyticsService.getMyPersonalPerformance(req.user) }); } catch (e) { next(e); }
  }
  static async exportManagementReport(req, res, next) {
    try {
      const out = await OperationsAnalyticsService.exportManagementReport(req.query, req.user, req);
      const { buildContentDisposition } = require('../../core/utils/downloadFilename');
      res.setHeader('Content-Type', out.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition(out.filename, false));
      return res.send(out.buffer);
    } catch (e) {
      return next(e);
    }
  }
}

module.exports = AnalyticsController;
