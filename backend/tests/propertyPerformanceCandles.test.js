jest.mock('../src/db/pool', () => ({ query: jest.fn() }));

const pool = require('../src/db/pool');
const OperationsAnalyticsService = require('../src/modules/analytics/operationsAnalytics.service');

describe('Property performance candlesticks', () => {
  beforeEach(() => jest.clearAllMocks());

  test('calculates OHLC from actual reservation records and hides financial access from SUPER_ADMIN', async () => {
    pool.query
      .mockResolvedValueOnce([[{ id: 7, name: 'BFA Apartments', property_type: 'ACCOMMODATION' }]])
      .mockResolvedValueOnce([[{ bucket: '2026-12-01', value: 2 }, { bucket: '2026-12-02', value: 5 }, { bucket: '2026-12-03', value: 1 }]]);

    const result = await OperationsAnalyticsService.getPropertyPerformanceCandles(
      { propertyId: '7', preset: '1W' },
      { id: 1, role: 'SUPER_ADMIN' }
    );

    expect(result.metric).toBe('reservation_activity');
    expect(result.candles[0]).toMatchObject({ open: 2, high: 5, low: 1, close: 1, records: 3 });
    expect(result.financialAccess).toBe(false);
  });

  test('returns an explicit empty-history state without manufacturing candles', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 8, name: 'BFA Event Centre', property_type: 'EVENT_VENUE' }]]).mockResolvedValueOnce([[]]);
    const result = await OperationsAnalyticsService.getPropertyPerformanceCandles(
      { propertyId: '8', preset: '1M' },
      { id: 2, role: 'OWNER' }
    );
    expect(result.metric).toBe('event_booking_activity');
    expect(result.candles).toEqual([]);
    expect(result.hasMeaningfulHistory).toBe(false);
    expect(result.insufficientHistoryMessage).toMatch(/No historical booking records/);
  });

  test('allows an assigned Manager to view history for any selected portfolio property', async () => {
    pool.query
      .mockResolvedValueOnce([[{ id: 12, name: 'Second Property', property_type: 'ACCOMMODATION' }]])
      .mockResolvedValueOnce([[{ bucket: '2026-12-10', value: 1 }]]);

    const result = await OperationsAnalyticsService.getPropertyPerformanceCandles(
      { propertyId: '12', preset: '1W' },
      { id: 3, role: 'MANAGER', propertyId: 1 }
    );

    expect(result.propertyId).toBe(12);
    expect(result.candles).toHaveLength(1);
  });
});
