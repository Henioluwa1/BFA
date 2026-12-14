const pool = require('../src/db/pool');
const EmployeeOnboardingService = require('../src/modules/employees/employeeOnboarding.service');
const OwnerOperationsService = require('../src/modules/ownerOperations/ownerOperations.service');

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

describe('Unified employee identity provisioning', () => {
  beforeEach(() => jest.clearAllMocks());

  test('creates one user, employee, and profile through one transaction', async () => {
    pool.query.mockResolvedValue([]);
    const calls = [];
    pool.withTransaction.mockImplementation(async (callback) => callback({
      query: jest.fn(async (sql) => {
        calls.push(sql);
        if (sql.startsWith('INSERT INTO users')) return [{ insertId: 101 }, []];
        if (sql.startsWith('SELECT id FROM employees')) return [[], []];
        if (sql.startsWith('INSERT INTO employees')) return [{ insertId: 202 }, []];
        if (sql.startsWith('INSERT INTO employee_profiles')) return [{ insertId: 303 }, []];
        return [[], []];
      }),
    }));

    const result = await EmployeeOnboardingService.createEmployeeAccount({
      fullName: 'Amina Bello',
      email: 'amina.identity.test@bfa.com',
      password: 'Password123!',
      role: 'MANAGER',
      propertyId: 7,
    });

    expect(result.userId).toBe(101);
    expect(result.employeeId).toBe(202);
    expect(calls.filter((sql) => sql.startsWith('INSERT INTO '))).toHaveLength(3);
    expect(calls.some((sql) => sql.startsWith('INSERT INTO employee_profiles'))).toBe(true);
    expect(pool.withTransaction).toHaveBeenCalledTimes(1);
  });

  test('rejects non-employee identities without opening a transaction', async () => {
    await expect(EmployeeOnboardingService.createEmployeeAccount({
      fullName: 'Property Owner',
      email: 'owner.identity.test@bfa.com',
      password: 'Password123!',
      role: 'OWNER',
    })).rejects.toThrow(/not eligible/i);
    expect(pool.withTransaction).not.toHaveBeenCalled();
  });

  test('Owner employee metrics count employee-only rows once and keep account totals distinct', async () => {
    pool.query.mockResolvedValue([
      { id: 1, user_id: 10, employment_status: 'ACTIVE', profile_completed: true, profile_employee_id: 1 },
      { id: 2, user_id: null, employment_status: 'ACTIVE', profile_completed: true, profile_employee_id: 2 },
      { id: 3, user_id: 11, employment_status: 'TERMINATED', profile_completed: false, profile_employee_id: 3 },
    ]);

    await expect(OwnerOperationsService.getEmployeeMetrics({ role: 'OWNER' })).resolves.toEqual({
      totalEmployeeRecords: 3,
      linkedEmployeeAccounts: 2,
      activeEmployees: 2,
      inactiveEmployees: 1,
      awaitingOnboarding: 1,
    });
  });
});
