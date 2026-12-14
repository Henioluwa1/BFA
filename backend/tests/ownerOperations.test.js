const pool = require('../src/db/pool');
const OwnerOperationsService = require('../src/modules/ownerOperations/ownerOperations.service');
const EmployeeOnboardingService = require('../src/modules/employees/employeeOnboarding.service');
const {
  OPERATIONS_CATALOGUE,
  isRoleEligibleForOperation,
} = require('../src/modules/ownerOperations/operationsCatalogue');
const { authContext } = require('../src/core/middleware/authContext');
const jwt = require('jsonwebtoken');
const config = require('../src/config');

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
  isPostgres: jest.fn(() => true),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  log: jest.fn().mockResolvedValue(true),
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/employees/employeeOnboarding.service', () => ({
  createEmployeeAccount: jest.fn(),
}));

const OWNER = { id: 7, name: 'Chief Emeka BFA', email: 'owner@bfa.com', role: 'OWNER' };
const ADMIN_CALLER = { id: 2, name: 'Sarah Jenkins', email: 'admin@bfa.com', role: 'ADMIN' };
const MANAGER_CALLER = { id: 3, name: 'Marcus Vance', email: 'manager@bfa.com', role: 'OPERATIONS_MANAGER' };

describe('Owner Staff & Operations Assignment Centre', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    EmployeeOnboardingService.createEmployeeAccount.mockResolvedValue({
      userId: 25,
      employeeId: 35,
      employeeCode: 'EMP-000025',
      propertyId: null,
      role: 'ADMIN',
    });
  });

  test('Blocks ADMIN and MANAGER from Owner-only governance methods', async () => {
    await expect(OwnerOperationsService.listEligibleStaff({}, ADMIN_CALLER)).rejects.toThrow(/Only the Property Owner/i);
    await expect(OwnerOperationsService.listEligibleStaff({}, MANAGER_CALLER)).rejects.toThrow(/Only the Property Owner/i);
    await expect(OwnerOperationsService.createStaffAccount({ name: 'X', email: 'x@bfa.com', password: 'Password123!', role: 'ADMIN' }, ADMIN_CALLER)).rejects.toThrow(/Only the Property Owner/i);
    await expect(OwnerOperationsService.assignAllEligible({ userId: 3 }, MANAGER_CALLER)).rejects.toThrow(/Only the Property Owner/i);
    await expect(OwnerOperationsService.getAssignmentHistory({}, ADMIN_CALLER)).rejects.toThrow(/Only the Property Owner/i);
  });

  test('Rejects non-Admin/Manager roles (e.g. RECEPTIONIST, OWNER, SUPER_ADMIN) on staff creation', async () => {
    for (const badRole of ['RECEPTIONIST', 'STAFF', 'AGENT', 'OWNER', 'SUPER_ADMIN']) {
      await expect(
        OwnerOperationsService.createStaffAccount(
          { name: 'Test User', email: 'test@bfa.com', password: 'Password123!', role: badRole },
          OWNER
        )
      ).rejects.toThrow(/Only ADMIN or MANAGER roles/i);
    }
  });

  test('Rejects duplicate email on staff creation', async () => {
    pool.query.mockResolvedValueOnce([{ id: 2 }]);
    await expect(
      OwnerOperationsService.createStaffAccount(
        { name: 'Dup Admin', email: 'admin@bfa.com', password: 'Password123!', role: 'ADMIN' },
        OWNER
      )
    ).rejects.toThrow(/already exists/i);
  });

  test('Owner creates ADMIN and MANAGER accounts without exposing password_hash', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('LOWER(u.email)')) return [];
      if (String(sql).includes('UPPER(u.role)')) {
        return [{ id: 25, name: 'New Admin', email: 'newadmin@bfa.com', phone: '+2348011112222', role: 'ADMIN', property_id: null, status: 'ACTIVE', created_at: new Date() }];
      }
      if (String(sql).includes('FROM operational_assignments')) return [];
      if (String(sql).includes('FROM employees e')) return [];
      return { insertId: 1 };
    });

    const created = await OwnerOperationsService.createStaffAccount(
      { name: 'New Admin', email: 'newadmin@bfa.com', phone: '+2348011112222', password: 'Password123!', role: 'ADMIN' },
      OWNER
    );

    expect(created.id).toBe(25);
    expect(created.roleLabel).toBe('ADMIN');
    expect(created.password_hash).toBeUndefined();
  });

  test('Blocks assigning Admin-only or Owner-only operations to a Manager', async () => {
    pool.query.mockResolvedValueOnce([
      { id: 3, name: 'Marcus Vance', email: 'manager@bfa.com', role: 'OPERATIONS_MANAGER', property_id: 1, status: 'ACTIVE' },
    ]);

    await expect(
      OwnerOperationsService.assignOperations(
        { userId: 3, operationKeys: ['EXPENSES_APPROVAL'] },
        OWNER
      )
    ).rejects.toThrow(/not authorized/i);

    pool.query.mockResolvedValueOnce([
      { id: 2, name: 'Sarah Jenkins', email: 'admin@bfa.com', role: 'ADMIN', property_id: null, status: 'ACTIVE' },
    ]);

    await expect(
      OwnerOperationsService.assignOperations(
        { userId: 2, operationKeys: ['OWNER_GOVERNANCE'] },
        OWNER
      )
    ).rejects.toThrow(/Owner-only and cannot be delegated/i);
  });

  test('ASSIGN ALL assigns only eligible operations for Manager (excludes Admin-only and Owner-only)', async () => {
    const mgrExpected = OPERATIONS_CATALOGUE.filter((op) => op.isDelegable && isRoleEligibleForOperation('OPERATIONS_MANAGER', op));
    expect(mgrExpected.some((o) => o.key === 'OWNER_GOVERNANCE')).toBe(false);
    expect(mgrExpected.some((o) => o.key === 'EXPENSES_APPROVAL')).toBe(false);
    expect(mgrExpected.some((o) => o.key === 'RESERVATIONS_MANAGEMENT')).toBe(true);

    pool.query
      .mockResolvedValueOnce([{ id: 3, name: 'Marcus Vance', email: 'manager@bfa.com', role: 'OPERATIONS_MANAGER', property_id: 1, status: 'ACTIVE' }])
      .mockResolvedValueOnce([{ id: 3, name: 'Marcus Vance', email: 'manager@bfa.com', role: 'OPERATIONS_MANAGER', property_id: 1, status: 'ACTIVE' }]);

    pool.withTransaction.mockImplementation(async (fn) => {
      const conn = {
        query: jest.fn().mockResolvedValue([[]]),
      };
      return fn(conn);
    });

    const res = await OwnerOperationsService.assignAllEligible({ userId: 3 }, OWNER);
    expect(res.changedCount).toBe(mgrExpected.length);
    expect(res.changes.every((c) => c.operationKey !== 'OWNER_GOVERNANCE' && c.operationKey !== 'EXPENSES_APPROVAL')).toBe(true);
  });

  test('authContext immediately invalidates JWT when user status is INACTIVE in DB', async () => {
    const token = jwt.sign({ id: 99, name: 'Deactivated', email: 'deact@bfa.com', role: 'ADMIN' }, config.security.jwtSecret);
    pool.query.mockResolvedValueOnce([{ status: 'INACTIVE' }]);

    const req = { headers: { authorization: `Bearer ${token}` }, id: 'req-1', ip: '127.0.0.1' };
    const res = {};
    const next = jest.fn();

    await authContext(req, res, next);
    expect(req.user).toBeNull();
    expect(next).toHaveBeenCalled();
  });
});
