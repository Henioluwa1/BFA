jest.mock('../src/db/pool', () => ({
  isPostgres: jest.fn(() => true),
  query: jest.fn(),
}));

jest.mock('../src/modules/properties/properties.service', () => ({
  validatePropertyScope: jest.fn(),
}));

const pool = require('../src/db/pool');
const PropertiesService = require('../src/modules/properties/properties.service');
const EventBookingsService = require('../src/modules/eventBookings/eventBookings.service');

describe('event booking availability', () => {
  beforeEach(() => jest.clearAllMocks());

  test('rejects a booking overlapping setup and cleanup window', async () => {
    pool.query
      .mockResolvedValueOnce([{ id: 9, status: 'ACTIVE' }])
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
});
