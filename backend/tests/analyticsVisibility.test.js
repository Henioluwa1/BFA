const AnalyticsRepository = require('../src/modules/analytics/analytics.repository');
const AnalyticsService = require('../src/modules/analytics/analytics.service');
const ReportsService = require('../src/modules/reports/reports.service');
const pool = require('../src/db/pool');

jest.mock('../src/db/pool', () => ({ query: jest.fn() }));
jest.mock('../src/modules/analytics/analytics.repository', () => ({
  getOverview: jest.fn(),
  getApartments: jest.fn(),
  getAgents: jest.fn(),
}));

describe('financial data visibility in shared operational analytics', () => {
  afterEach(() => jest.clearAllMocks());

  test.each(['SUPER_ADMIN', 'MANAGER', 'RECEPTIONIST', 'STAFF', 'AGENT'])(
    'omits company financial totals from the overview for %s', async (role) => {
      AnalyticsRepository.getOverview.mockResolvedValue({
        summary: {
          totalUnits: 12,
          adr: 90000,
          revPar: 80000,
          totalRevenue: 960000,
          grossCollected: 700000,
          totalRefunded: 10000,
          collectedRevenue: 690000,
          outstandingReceivables: 270000,
          totalExpenses: 200000,
          netOperatingIncome: 490000,
          profitMargin: 71,
          totalBookings: 14,
        },
        dailyTrends: [{ date: '2026-12-01', bookings: 2, revenue: 180000 }],
      });

      const result = await AnalyticsService.getOverview({}, { user: { role } });

      expect(result.summary).toEqual({ totalUnits: 12, totalBookings: 14 });
      expect(result.dailyTrends).toEqual([{ date: '2026-12-01', bookings: 2 }]);
    }
  );

  test.each(['MANAGER', 'SUPER_ADMIN', 'RECEPTIONIST', 'STAFF', 'AGENT'])(
    'blocks direct financial report service calls for %s', async (role) => {
      await expect(ReportsService.getFinancialReport({ user: { role, propertyId: 1 } }))
        .rejects.toMatchObject({ statusCode: 403 });
    }
  );

  test.each(['MANAGER', 'SUPER_ADMIN'])(
    'removes property and agent cost fields from legacy analytics for %s', async (role) => {
      const AnalyticsRepository = require('../src/modules/analytics/analytics.repository');
      AnalyticsRepository.getApartments.mockResolvedValue([{ unit_number: '201', revenue_generated: 90000, maintenance_cost: 12000, adr: 90000, rev_par: 90000 }]);
      AnalyticsRepository.getAgents.mockResolvedValue([{ name: 'Agent A', commission_rate: 10, total_volume_brought: 120000, total_commission_generated: 12000, paid_commission: 5000, pending_commission: 7000 }]);

      const user = { role, propertyId: 2 };
      const apartments = await AnalyticsService.getApartments({}, { user });
      const agents = await AnalyticsService.getAgents({}, { user });

      expect(apartments[0]).toEqual({ unit_number: '201' });
      expect(agents[0]).toEqual({ name: 'Agent A' });
    }
  );

  test('removes maintenance costs from the report payload for MANAGER', async () => {
    pool.query.mockResolvedValue([{ issue_code: 'M-1', estimated_cost: 12000, actual_cost: 10000 }]);

    const rows = await ReportsService.getMaintenanceReport({ user: { role: 'MANAGER', propertyId: 2 } });

    expect(rows).toEqual([{ issue_code: 'M-1' }]);
  });
});
