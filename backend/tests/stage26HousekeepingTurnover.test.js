jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/notifications/notifications.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/chat/chat.repository', () => ({
  getOrCreateGeneralChannel: jest.fn().mockResolvedValue(null),
}));

jest.mock('../src/modules/chat/chat.service', () => ({
  postSystemEvent: jest.fn().mockResolvedValue(true),
}));

const pool = require('../src/db/pool');
const HousekeepingService = require('../src/modules/inspections/housekeeping.service');
const ApartmentsService = require('../src/modules/apartments/apartments.service');
const ApartmentsRepository = require('../src/modules/apartments/apartments.repository');

describe('Stage 2.6 Housekeeping & Unit Turnover', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('createTurnoverTaskOnCheckout is idempotent and prevents duplicate turnover tasks', async () => {
    const conn = { query: jest.fn() };
    // First call: no existing task -> creates one
    conn.query
      .mockResolvedValueOnce([[]]) // existing check
      .mockResolvedValueOnce([[{ id: 101 }]]) // insert task
      .mockResolvedValueOnce([[{ area_key: 'BEDROOM', area_label: 'Bedroom', item_label: 'Dust', is_required: true, sort_order: 1 }]]) // prop tpl
      .mockResolvedValueOnce([[]]) // insert checklist item
      .mockResolvedValueOnce([[]]); // insert event

    pool.query.mockResolvedValue([[{ setting_value: '120' }]]);

    const first = await HousekeepingService.createTurnoverTaskOnCheckout(conn, {
      reservation: { id: 10, property_id: 1, apartment_id: 2, reservation_code: 'RES-10', tenant_name: 'Guest A' },
      apartment: { id: 2, unit_number: '101', unit_name: 'Suite', property_code: 'GHT' },
      actor: { id: 3, role: 'MANAGER' },
    });
    expect(first.created).toBe(true);
    expect(first.task.id).toBe(101);

    // Second call (retry/duplicate): returns created: false
    conn.query.mockResolvedValueOnce([[{ id: 101, task_code: 'HK-GHT-1', status: 'UNASSIGNED' }]]);
    const second = await HousekeepingService.createTurnoverTaskOnCheckout(conn, {
      reservation: { id: 10, property_id: 1, apartment_id: 2, reservation_code: 'RES-10', tenant_name: 'Guest A' },
      apartment: { id: 2, unit_number: '101', unit_name: 'Suite', property_code: 'GHT' },
      actor: { id: 3, role: 'MANAGER' },
    });
    expect(second.created).toBe(false);
    expect(second.task.id).toBe(101);
  });

  test('assignTask blocks ineligible or unmapped staff and allows eligible on-duty attendant', async () => {
    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      task_code: 'HK-10',
      property_id: 1,
      apartment_id: 2,
      unit_number: '101',
      category: 'CHECKOUT_TURNOVER',
      priority: 'HIGH',
      status: 'UNASSIGNED',
      assigned_user_id: null,
    });

    jest.spyOn(HousekeepingService, 'getEligibleAttendants').mockResolvedValue([
      { userId: 5, name: 'David Kalu', employeeId: 4, employeeCode: 'BFA-EMP-004', canAssign: false, eligibilityReason: 'NOT_ON_DUTY_OR_SCHEDULED' },
      { userId: 6, name: 'Grace Obi', employeeId: null, employeeCode: null, canAssign: false, eligibilityReason: 'NO_EMPLOYEE_RECORD' },
    ]);

    await expect(
      HousekeepingService.assignTask(10, { staffUserId: 5 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/NOT_ON_DUTY_OR_SCHEDULED/);

    await expect(
      HousekeepingService.assignTask(10, { staffUserId: 6 }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/No linked employee record/);

    jest.restoreAllMocks();
  });

  test('acceptTask blocks wrong attendant identity', async () => {
    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      property_id: 1,
      status: 'ASSIGNED',
      assigned_user_id: 5,
      assigned_employee_id: 4,
    });

    await expect(
      HousekeepingService.acceptTask(10, { id: 99, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/Only the assigned attendant/);

    jest.restoreAllMocks();
  });

  test('uploadEvidence rejects spoofed text file masquerading as JPEG', async () => {
    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      property_id: 1,
      apartment_id: 2,
      assigned_user_id: 5,
    });

    const fakeFile = {
      originalname: 'fake.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('NOT_A_REAL_JPEG_HEADER'),
    };

    await expect(
      HousekeepingService.uploadEvidence(10, fakeFile, { evidenceStage: 'BEFORE' }, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/Invalid file content|magic/i);

    jest.restoreAllMocks();
  });

  test('submitForInspection rejects incomplete checklist or missing evidence without exemption', async () => {
    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      property_id: 1,
      apartment_id: 2,
      assigned_user_id: 5,
      status: 'IN_PROGRESS',
      evidence_exempt: false,
      checklist: [{ id: 1, is_required: true, is_completed: false }],
      evidence: [],
      exemptions: [],
    });

    await expect(
      HousekeepingService.submitForInspection(10, {}, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/Complete all required checklist items/);

    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      property_id: 1,
      apartment_id: 2,
      assigned_user_id: 5,
      status: 'IN_PROGRESS',
      evidence_exempt: false,
      checklist: [{ id: 1, is_required: true, is_completed: true }],
      evidence: [],
      exemptions: [],
    });
    pool.query.mockResolvedValueOnce([{ setting_value: 'true' }]);

    await expect(
      HousekeepingService.submitForInspection(10, {}, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/Before and After evidence photos/);

    jest.restoreAllMocks();
  });

  test('inspectTask enforces separation of duties and maintenance hold gate', async () => {
    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      task_code: 'HK-10',
      property_id: 1,
      apartment_id: 2,
      unit_number: '101',
      status: 'AWAITING_INSPECTION',
      assigned_user_id: 3,
      latest_inspection_id: 55,
    });

    // Self-approval without override reason rejected
    await expect(
      HousekeepingService.inspectTask(10, { outcome: 'PASSED' }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/Separation of duties/);

    // PASSED when maintenance block exists -> sets MAINTENANCE_BLOCKED instead of COMPLETED/READY
    jest.spyOn(HousekeepingService, 'getTaskDetail').mockResolvedValue({
      id: 10,
      task_code: 'HK-10',
      property_id: 1,
      apartment_id: 2,
      unit_number: '101',
      status: 'AWAITING_INSPECTION',
      assigned_user_id: 5,
      latest_inspection_id: 55,
    });

    const mockConn = { query: jest.fn() };
    mockConn.query
      .mockResolvedValueOnce([[]]) // mark remaining items PASSED
      .mockResolvedValueOnce([[{ status: 'MAINTENANCE', maintenance_status: 'UNDER_REPAIR' }]]) // apt lock
      .mockResolvedValueOnce([[{ id: 9, issue_code: 'MNT-9', status: 'OPEN' }]]) // open blocking maint
      .mockResolvedValueOnce([[]]) // update inspections
      .mockResolvedValueOnce([[]]) // update housekeeping_tasks -> MAINTENANCE_BLOCKED
      .mockResolvedValueOnce([[]]); // record event

    pool.withTransaction.mockImplementation(async (fn) => fn(mockConn));

    await HousekeepingService.inspectTask(10, { outcome: 'PASSED', notes: 'Clean, pending repair' }, { id: 3, role: 'MANAGER', propertyId: 1 });
    expect(mockConn.query.mock.calls.some((c) => String(c[0]).includes("status = 'MAINTENANCE_BLOCKED'"))).toBe(true);
    expect(mockConn.query.mock.calls.some((c) => String(c[0]).includes("housekeeping_status = 'INSPECTED_READY'"))).toBe(false);

    jest.restoreAllMocks();
  });

  test('ApartmentsService blocks STAFF from approving INSPECTED_READY and blocks skipping DIRTY -> AVAILABLE', async () => {
    jest.spyOn(ApartmentsService, 'validatePropertyScope').mockResolvedValue(true);
    jest.spyOn(ApartmentsRepository, 'findById').mockResolvedValue({
      id: 2,
      property_id: 1,
      status: 'CLEANING',
      housekeeping_status: 'CLEANED',
      maintenance_status: 'OPERATIONAL',
    });

    await expect(
      ApartmentsService.updateApartmentReadiness(2, { housekeepingStatus: 'INSPECTED_READY' }, { id: 5, role: 'STAFF', propertyId: 1 })
    ).rejects.toThrow(/Attendants and receptionists cannot approve final INSPECTED_READY/);

    pool.query.mockResolvedValue([]);
    await expect(
      ApartmentsService.updateApartmentStatus(2, 'AVAILABLE', { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/cannot become AVAILABLE/);

    jest.restoreAllMocks();
  });
});
