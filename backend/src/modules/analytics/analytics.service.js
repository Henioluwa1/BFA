const AnalyticsRepository = require('./analytics.repository');

class AnalyticsService {
  static async getOverview(query, req = null) {
    const result = await AnalyticsRepository.getOverview({
      ...query,
      user: req?.user,
    });
    if (String(req?.user?.role || '').toUpperCase() === 'SUPER_ADMIN' && result) {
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
    return AnalyticsRepository.getApartments({
      ...query,
      user: req?.user,
    });
  }

  static async getAgents(query, req = null) {
    return AnalyticsRepository.getAgents({
      ...query,
      user: req?.user,
    });
  }

  static async getOperations(query, req = null) {
    return AnalyticsRepository.getOperations({
      ...query,
      user: req?.user,
    });
  }
}

module.exports = AnalyticsService;
