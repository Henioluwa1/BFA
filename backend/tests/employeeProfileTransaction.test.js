const pool = require('../src/db/pool');
const EmployeesRepository = require('../src/modules/employees/employees.repository');
const EmployeeActivitiesService = require('../src/modules/employees/employeeActivities.service');
const AuditService = require('../src/core/audit/audit.service');
const EmployeesService = require('../src/modules/employees/employees.service');

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
  isPostgres: jest.fn(() => true),
}));

jest.mock('../src/modules/employees/employees.repository', () => ({
  create: jest.fn(),
  update: jest.fn(),
  upsertProfile: jest.fn(),
}));

jest.mock('../src/modules/employees/employeeActivities.service', () => ({
  recordActivity: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

describe('Self-service employee profile transaction', () => {
  const req = { user: { id: 50, email: 'staff@test.local', role: 'STAFF' } };

  beforeEach(() => {
    jest.clearAllMocks();
    EmployeesRepository.create.mockResolvedValue(501);
    EmployeesRepository.update.mockResolvedValue(true);
    EmployeesRepository.upsertProfile.mockResolvedValue(true);
    EmployeesService.getMyProfile = jest.fn().mockResolvedValue({
      is_user_profile: true,
      user_id: 50,
      employee_code: 'USR-0050',
      first_name: 'Test',
      last_name: 'Staff',
      full_name: 'Test Staff',
      email: 'staff@test.local',
      property_id: 1,
      department: 'OPERATIONS',
      job_title: 'STAFF',
      phone: 'PENDING',
    });
    EmployeesService.syncProfileCompletion = jest.fn().mockResolvedValue(true);
  });

  test('creates employee and profile on the same transaction connection', async () => {
    const conn = { query: jest.fn() };
    pool.withTransaction.mockImplementation(async (callback) => callback(conn));
    EmployeesRepository.create.mockResolvedValue(501);

    await EmployeesService.updateMyProfile({
      phone: '+2348000000000',
      address: '1 Test Street',
      city: 'Lagos',
      state: 'Lagos',
      emergency_contact_name: 'Contact',
      emergency_contact_phone: '+2348000000001',
      emergency_contact_relation: 'Sibling',
      qualifications: 'BSc',
      skills: 'Operations',
    }, req);

    expect(EmployeesRepository.create).toHaveBeenCalledWith(expect.objectContaining({ user_id: 50 }), conn);
    expect(EmployeesRepository.update).toHaveBeenCalledWith(501, expect.any(Object), conn);
    expect(EmployeesRepository.upsertProfile).toHaveBeenCalledWith(501, expect.any(Object), conn);
    expect(EmployeeActivitiesService.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 501 }), conn);
  });

  test('propagates profile failure so the transaction can roll back employee creation', async () => {
    const conn = { query: jest.fn() };
    pool.withTransaction.mockImplementation(async (callback) => callback(conn));
    EmployeesRepository.create.mockResolvedValue(502);
    EmployeesRepository.upsertProfile.mockRejectedValue(new Error('profile insert failed'));

    await expect(EmployeesService.updateMyProfile({ phone: '+2348000000000' }, req)).rejects.toThrow('profile insert failed');
    expect(EmployeesRepository.create).toHaveBeenCalledWith(expect.any(Object), conn);
    expect(EmployeesRepository.upsertProfile).toHaveBeenCalledWith(502, expect.any(Object), conn);
  });

  test('updates an existing employee profile without creating a duplicate employee', async () => {
    EmployeesService.getMyProfile = jest.fn().mockResolvedValue({
      id: 503, user_id: 50, is_user_profile: false, phone: '+2348000000000', property_id: 1,
    });
    const conn = { query: jest.fn() };
    pool.withTransaction.mockImplementation(async (callback) => callback(conn));

    await EmployeesService.updateMyProfile({ phone: '+2348111111111' }, req);

    expect(EmployeesRepository.create).not.toHaveBeenCalled();
    expect(EmployeesRepository.update).toHaveBeenCalledWith(503, expect.any(Object), conn);
    expect(EmployeesRepository.upsertProfile).toHaveBeenCalledWith(503, expect.any(Object), conn);
  });
});
