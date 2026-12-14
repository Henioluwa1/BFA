const pool = require('../src/db/pool');
const EmployeesRepository = require('../src/modules/employees/employees.repository');

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

describe('Employee directory property scope', () => {
  beforeEach(() => jest.clearAllMocks());

  test('Owner without an explicit directory filter receives company-wide employees and stats', async () => {
    pool.query
      .mockResolvedValueOnce([{ total: 3 }])
      .mockResolvedValueOnce([{ id: 1 }, { id: 2 }, { id: 3 }])
      .mockResolvedValueOnce([{ id: 1, employment_status: 'ACTIVE' }, { id: 2, employment_status: 'ON_LEAVE' }, { id: 3, employment_status: 'TERMINATED' }]);

    const user = { id: 7, role: 'OWNER', propertyId: null };
    const list = await EmployeesRepository.findAll({ user, limit: 100 });
    const stats = await EmployeesRepository.getStats({ user });

    expect(list.pagination.total).toBe(3);
    expect(stats.totalEmployees).toBe(3);
    expect(pool.query.mock.calls[0][0]).not.toContain('e.property_id = ?');
    expect(pool.query.mock.calls[2][0]).toBe('SELECT * FROM employees WHERE 1=1');
  });

  test('Owner explicit directory filter narrows results intentionally', async () => {
    pool.query
      .mockResolvedValueOnce([{ total: 1 }])
      .mockResolvedValueOnce([{ id: 2, property_id: 9 }])
      .mockResolvedValueOnce([{ id: 2, property_id: 9, employment_status: 'ACTIVE' }]);

    const user = { id: 7, role: 'OWNER', propertyId: null };
    const list = await EmployeesRepository.findAll({ user, propertyId: 9, limit: 100 });
    const stats = await EmployeesRepository.getStats({ user, propertyId: 9 });

    expect(list.pagination.total).toBe(1);
    expect(stats.totalEmployees).toBe(1);
    expect(pool.query.mock.calls[0][0]).toContain('e.property_id = ?');
    expect(pool.query.mock.calls[0][1]).toContain(9);
  });

  test('Manager scope overrides an out-of-scope explicit filter', async () => {
    pool.query
      .mockResolvedValueOnce([{ total: 1 }])
      .mockResolvedValueOnce([{ id: 4, property_id: 3 }])
      .mockResolvedValueOnce([{ id: 4, property_id: 3, employment_status: 'ACTIVE' }]);

    const user = { id: 3, role: 'OPERATIONS_MANAGER', propertyId: 3 };
    await EmployeesRepository.findAll({ user, propertyId: 99, limit: 100 });
    await EmployeesRepository.getStats({ user, propertyId: 99 });

    expect(pool.query.mock.calls[0][0]).toContain('(e.property_id = ? OR e.property_id IS NULL)');
    expect(pool.query.mock.calls[0][1]).toContain(3);
    expect(pool.query.mock.calls[2][0]).toContain('(property_id = ? OR property_id IS NULL)');
    expect(pool.query.mock.calls[2][1]).toContain(3);
  });
});
