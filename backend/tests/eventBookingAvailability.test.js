jest.mock('../src/db/pool', () => ({
  isPostgres: jest.fn(() => true),
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/modules/properties/properties.service', () => ({
  validatePropertyScope: jest.fn(),
}));

const pool = require('../src/db/pool');
const PropertiesService = require('../src/modules/properties/properties.service');
const EventBookingsService = require('../src/modules/eventBookings/eventBookings.service');

describe('event booking availability', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.withTransaction.mockImplementation((callback) => callback(pool));
  });

  test('rejects a booking overlapping setup and cleanup window', async () => {
    pool.query
      .mockResolvedValueOnce([{ allow_combined_space_booking: false }])
      .mockResolvedValueOnce([{ id: 9, status: 'ACTIVE' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 77 }]);

    await expect(EventBookingsService.create({
      property_id: 2,
      event_space_id: 9,
      customer_name: 'Test Customer',
      event_name: 'Conference',
      event_date: '2026-12-20',
      start_time: '12:00',
      end_time: '15:00',
      setup_start_time: '10:00',
      cleanup_end_time: '17:00',
    }, { id: 4, role: 'MANAGER' })).rejects.toThrow('already booked');
    expect(PropertiesService.validatePropertyScope).toHaveBeenCalledWith({ id: 4, role: 'MANAGER' }, 2);
  });

  test('scopes availability to the selected event space', async () => {
    pool.query.mockResolvedValueOnce([]);

    await expect(EventBookingsService.ensureAvailable({
      event_space_id: 10,
      event_date: '2026-12-20',
      start_time: '12:00',
      end_time: '15:00',
      setup_start_time: '10:00',
      cleanup_end_time: '17:00',
    })).resolves.toBeUndefined();

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('event_space_id = ?');
    expect(params[0]).toBe(10);
    expect(params[1]).toBe('2026-12-20');
  });

  test('rejects combined booking when the property setting is disabled', async () => {
    pool.query.mockResolvedValueOnce([{ allow_combined_space_booking: false }]);

    await expect(EventBookingsService.create({
      property_id: 2,
      event_space_ids: [9, 10],
      customer_name: 'Test Customer',
      event_name: 'Conference',
    }, { id: 4, role: 'MANAGER' })).rejects.toThrow('disabled');
    expect(pool.withTransaction).not.toHaveBeenCalled();
  });

  test('creates one combined reference with both spaces atomically when enabled', async () => {
    pool.query
      .mockResolvedValueOnce([{ allow_combined_space_booking: true }])
      .mockResolvedValueOnce([{ id: 9, status: 'ACTIVE' }])
      .mockResolvedValueOnce([{ id: 10, status: 'ACTIVE' }])
      .mockResolvedValueOnce([{ id: 81, event_space_id: 9 }, { id: 82, event_space_id: 10 }]);
    const calls = [];
    const conn = { query: jest.fn(async (sql) => {
      calls.push(sql);
      if (sql.includes('SELECT id FROM event_bookings')) return [[]];
      if (sql.includes('event_booking_groups')) return [{ insertId: 70 }];
      if (sql.includes('INSERT INTO event_bookings')) return [{ insertId: calls.filter((item) => item.includes('INSERT INTO event_bookings')).length + 80 }];
      return [[]];
    }) };
    pool.withTransaction.mockImplementation((callback) => callback(conn));

    const result = await EventBookingsService.create({
      property_id: 2,
      event_space_ids: [9, 10],
      customer_name: 'Test Customer',
      event_name: 'Conference',
      event_date: '2026-12-20',
      start_time: '12:00',
      end_time: '15:00',
      setup_start_time: '10:00',
      cleanup_end_time: '17:00',
    }, { id: 4, role: 'MANAGER' });

    expect(result.bookingGroupId).toBe(70);
    expect(result.bookingCode).toMatch(/^EVT-/);
    expect(result.bookings).toHaveLength(2);
    expect(calls.filter((sql) => sql.includes('INSERT INTO event_bookings'))).toHaveLength(2);
  });

  test('rejects the whole combined booking when either space conflicts', async () => {
    pool.query
      .mockResolvedValueOnce([{ allow_combined_space_booking: true }])
      .mockResolvedValueOnce([{ id: 9, status: 'ACTIVE' }])
      .mockResolvedValueOnce([{ id: 10, status: 'ACTIVE' }]);
    const conn = { query: jest.fn(async (sql) => sql.includes('SELECT id FROM event_bookings') ? [[{ id: 1 }]] : [[]]) };
    pool.withTransaction.mockImplementation((callback) => callback(conn));

    await expect(EventBookingsService.create({
      property_id: 2,
      event_space_ids: [9, 10],
      customer_name: 'Test Customer',
      event_name: 'Conference',
      event_date: '2026-12-20',
      start_time: '12:00',
      end_time: '15:00',
    }, { id: 4, role: 'MANAGER' })).rejects.toThrow('already booked');
    expect(conn.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO event_booking_groups'), expect.anything());
  });

  test('preserves single-space booking behaviour when combined booking is disabled', async () => {
    pool.query
      .mockResolvedValueOnce([{ allow_combined_space_booking: false }])
      .mockResolvedValueOnce([{ id: 9, status: 'ACTIVE' }])
      .mockResolvedValueOnce([{ id: 81, event_space_id: 9 }]);
    const conn = { query: jest.fn(async (sql) => {
      if (sql.includes('SELECT id FROM event_bookings')) return [[]];
      if (sql.includes('INSERT INTO event_bookings')) return [{ insertId: 81 }];
      return [[]];
    }) };
    pool.withTransaction.mockImplementation((callback) => callback(conn));

    const result = await EventBookingsService.create({
      property_id: 2,
      event_space_id: 9,
      customer_name: 'Test Customer',
      event_name: 'Private Event',
      event_date: '2026-12-20',
      start_time: '12:00',
      end_time: '15:00',
    }, { id: 4, role: 'MANAGER' });
    expect(result.id).toBe(81);
  });
});
