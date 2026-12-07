const AnalyticsRepository = require('./analytics.repository');

class AnalyticsService {
  static async getOverview(query, req = null) {
    const result = await AnalyticsRepository.getOverview({
      ...query,
      user: req?.user,
    });
    const role = String(req?.user?.role || '').toUpperCase();
    const hasFinancialAccess = ['OWNER', 'ADMIN', 'OPERATIONS_MANAGER'].includes(role);
    if (!hasFinancialAccess && result) {
      if (result.summary) {
        const {
          adr, revPar, totalRevenue, grossCollected, totalRefunded,
          collectedRevenue, outstandingReceivables, totalExpenses,
          netOperatingIncome, profitMargin,
          ...operationalSummary
        } = result.summary;
        result.summary = operationalSummary;
      }
      if (Array.isArray(result.dailyTrends)) {
        result.dailyTrends = result.dailyTrends.map(({ revenue, ...rest }) => rest);
      }
    }
    return result;
  }

  static async getReservations(query, req = null) {
    return AnalyticsRepository.getReservations({
      ...query,
      user: req?.user,
    });
  }

  static async getApartments(query, req = null) {
    const rows = await AnalyticsRepository.getApartments({
      ...query,
      user: req?.user,
    });
    const role = String(req?.user?.role || '').toUpperCase();
    if (['OWNER', 'ADMIN', 'OPERATIONS_MANAGER'].includes(role)) return rows;
    return rows.map(({ revenue_generated, maintenance_cost, adr, rev_par, ...row }) => row);
  }

  static async getAgents(query, req = null) {
    const rows = await AnalyticsRepository.getAgents({
      ...query,
      user: req?.user,
    });
    const role = String(req?.user?.role || '').toUpperCase();
    if (['OWNER', 'ADMIN', 'OPERATIONS_MANAGER', 'AGENT'].includes(role)) return rows;
    return rows.map(({ commission_rate, commission_type, total_volume_brought, total_commission_generated, paid_commission, pending_commission, ...row }) => row);
  }

  static async getOperations(query, req = null) {
    return AnalyticsRepository.getOperations({
      ...query,
      user: req?.user,
    });
  }
}

module.exports = AnalyticsService;
