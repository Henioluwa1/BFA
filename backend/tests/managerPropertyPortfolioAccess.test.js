jest.mock('../src/db/pool', () => ({ query: jest.fn() }));

const pool = require('../src/db/pool');
const PropertiesRepository = require('../src/modules/properties/properties.repository');
const PropertiesService = require('../src/modules/properties/properties.service');

describe('Manager property portfolio access', () => {
  beforeEach(() => jest.clearAllMocks());

  test('lists the full property portfolio even when the Manager has a primary property assignment', async () => {
    pool.query.mockResolvedValue([
      { id: 1, name: 'Property One' },
      { id: 2, name: 'Property Two' },
    ]);

    const rows = await PropertiesRepository.findAll({
      user: { id: 10, role: 'MANAGER', propertyId: 1 },
    });

    expect(rows).toHaveLength(2);
    const sql = pool.query.mock.calls[0][0];
    expect(sql).not.toContain('user_property_assignments');
    expect(sql).not.toContain('u.property_id');
  });

  test('allows a Manager to open any property in the portfolio', async () => {
    await expect(
      PropertiesService.validatePropertyScope({ id: 10, role: 'MANAGER', propertyId: 1 }, 99)
    ).resolves.toBeUndefined();
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('does not change assignment enforcement for Operations Manager', async () => {
    pool.query.mockResolvedValue([]);
    await expect(
      PropertiesService.validatePropertyScope({ id: 11, role: 'OPERATIONS_MANAGER', propertyId: 1 }, 99)
    ).rejects.toThrow(/not assigned/i);
    expect(pool.query).toHaveBeenCalled();
  });
});
