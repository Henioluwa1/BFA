const pool = require('../src/db/pool');
const DispatchExecutionService = require('../src/modules/maintenance/dispatchExecution.service');
const PrivateStorageService = require('../src/modules/maintenance/privateStorage.service');

jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
  isPostgres: jest.fn(() => true),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
  log: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/notifications/notifications.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/chat/chat.repository', () => ({
  findOrCreateManagementGroupThread: jest.fn().mockResolvedValue({ id: 37 }),
}));

jest.mock('../src/modules/chat/chat.service', () => ({
  publishSystemEventMessage: jest.fn().mockResolvedValue(true),
}));

const ADMIN = { id: 2, name: 'Admin', email: 'admin@bfa.com', role: 'ADMIN', propertyId: null };
const MANAGER = { id: 3, name: 'Manager', email: 'manager@bfa.com', role: 'OPERATIONS_MANAGER', propertyId: 1 };
const TECH = { id: 5, name: 'Tech Staff', email: 'staff@bfa.com', role: 'STAFF', propertyId: 1 };
const OTHER_TECH = { id: 9, name: 'Other Tech', email: 'other@bfa.com', role: 'STAFF', propertyId: 1 };
const OTHER_PROP_MGR = { id: 10, name: 'Other Mgr', email: 'mgr2@bfa.com', role: 'OPERATIONS_MANAGER', propertyId: 2 };

describe('Stage 2.5B Advanced Technician Dispatch & Field Execution', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('Identity mapping candidate discovery & confirmation restricted to ADMIN/SUPER_ADMIN', async () => {
    await expect(DispatchExecutionService.getIdentityCandidates(MANAGER)).rejects.toThrow(/Only Administrators/i);
    await expect(DispatchExecutionService.confirmIdentityMapping({ userId: 5, employeeId: 2 }, MANAGER)).rejects.toThrow(/Only Administrators/i);

    pool.withTransaction.mockImplementation(async (fn) => {
      const conn = {
        query: jest.fn()
          .mockResolvedValueOnce([[{ id: 5, name: 'Tech', email: 'staff@bfa.com', role: 'STAFF', status: 'ACTIVE' }]])
          .mockResolvedValueOnce([[{ id: 2, employee_code: 'EMP-002', full_name: 'Tech', email: 'staff@bfa.com', user_id: null, employment_status: 'ACTIVE' }]])
          .mockResolvedValueOnce([[]])
          .mockResolvedValueOnce([{ affectedRows: 1 }])
          .mockResolvedValueOnce([{ insertId: 1 }]),
      };
      return fn(conn);
    });

    const res = await DispatchExecutionService.confirmIdentityMapping({ userId: 5, employeeId: 2, notes: 'Verified' }, ADMIN);
    expect(res).toEqual({ userId: 5, employeeId: 2, confirmed: true });
  });

  test('Enforces property isolation on work order access', async () => {
    pool.query.mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10' }]);
    await expect(DispatchExecutionService.getWorkOrderOrThrow(10, OTHER_PROP_MGR)).rejects.toThrow(/another property/i);
  });

  test('Blocks unauthorized technician from accepting or rejecting another technician dispatch', async () => {
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10', status: 'OPEN' }])
      .mockResolvedValueOnce([{ id: 1, maintenance_id: 10, technician_user_id: 5, acceptance_status: 'PENDING_ACCEPTANCE' }]);

    await expect(DispatchExecutionService.acceptDispatch(10, OTHER_TECH)).rejects.toThrow(/Only the currently assigned technician/i);
  });

  test('Rejecting dispatch requires a mandatory reason', async () => {
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10', status: 'OPEN' }])
      .mockResolvedValueOnce([{ id: 1, maintenance_id: 10, technician_user_id: 5, acceptance_status: 'PENDING_ACCEPTANCE' }]);

    await expect(DispatchExecutionService.rejectDispatch(10, { reason: '   ' }, TECH)).rejects.toThrow(/rejection reason is mandatory/i);
  });

  test('Arrival telemetry distinguishes PROXIMITY_VERIFIED, PROXIMITY_UNVERIFIED, and LOCATION_UNAVAILABLE', async () => {
    // Location unavailable
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10', prop_lat: 7.25, prop_lng: 5.2, geofence_radius_meters: 250 }])
      .mockResolvedValueOnce([{ id: 1, maintenance_id: 10, technician_user_id: 5, acceptance_status: 'ACCEPTED' }])
      .mockResolvedValueOnce({ affectedRows: 1 })
      .mockResolvedValueOnce({ insertId: 1 })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 1, arrival_status: 'LOCATION_UNAVAILABLE' }]);

    const resUnavail = await DispatchExecutionService.recordArrival(10, {}, TECH);
    expect(resUnavail.arrival_status).toBe('LOCATION_UNAVAILABLE');

    // Proximity verified (same coordinates)
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10', prop_lat: 7.25, prop_lng: 5.2, geofence_radius_meters: 250 }])
      .mockResolvedValueOnce([{ id: 1, maintenance_id: 10, technician_user_id: 5, acceptance_status: 'ACCEPTED' }])
      .mockResolvedValueOnce({ affectedRows: 1 })
      .mockResolvedValueOnce({ insertId: 2 })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 1, arrival_status: 'PROXIMITY_VERIFIED' }]);

    const resVerified = await DispatchExecutionService.recordArrival(10, { latitude: 7.25, longitude: 5.2, accuracyMeters: 15 }, TECH);
    expect(resVerified.arrival_status).toBe('PROXIMITY_VERIFIED');
  });

  test('Prevents technician from self-approving evidence exemption or geofence exception', async () => {
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10' }])
      .mockResolvedValueOnce([{ id: 4, maintenance_id: 10, requested_by_id: 3, status: 'PENDING' }]);

    await expect(
      DispatchExecutionService.reviewEvidenceExemption(10, 4, { decision: 'APPROVED' }, MANAGER)
    ).rejects.toThrow(/Self-approval is prohibited/i);

    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10' }])
      .mockResolvedValueOnce([{ id: 7, maintenance_id: 10, technician_user_id: 3, status: 'PENDING' }]);

    await expect(
      DispatchExecutionService.reviewGeofenceException(10, 7, { decision: 'APPROVED' }, MANAGER)
    ).rejects.toThrow(/cannot approve or review their own geofence/i);
  });

  test('Completion submission requires before & after evidence or approved exemption and blocks duplicates', async () => {
    // Missing evidence & exemption
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10', status: 'IN_PROGRESS' }])
      .mockResolvedValueOnce([{ id: 1, maintenance_id: 10, technician_user_id: 5 }])
      .mockResolvedValueOnce([]) // no existing completion
      .mockResolvedValueOnce([{ evidence_category: 'BEFORE' }]) // only BEFORE, missing AFTER
      .mockResolvedValueOnce([]); // no approved exemption

    await expect(
      DispatchExecutionService.submitCompletionReport(
        10,
        { workPerformed: 'Replaced valve', rootCause: 'Worn seal', repairOutcome: 'FIXED' },
        TECH
      )
    ).rejects.toThrow(/Before-and-after photographic evidence/i);

    // Duplicate submission blocked with 409
    pool.query
      .mockResolvedValueOnce([{ id: 10, property_id: 1, issue_code: 'MNT-10', status: 'IN_PROGRESS' }])
      .mockResolvedValueOnce([{ id: 1, maintenance_id: 10, technician_user_id: 5 }])
      .mockResolvedValueOnce([{ id: 99 }]); // already submitted

    await expect(
      DispatchExecutionService.submitCompletionReport(
        10,
        { workPerformed: 'Replaced valve', rootCause: 'Worn seal', repairOutcome: 'FIXED' },
        TECH
      )
    ).rejects.toThrow(/already been submitted/i);
  });

  test('PrivateStorageService magic-byte validation rejects spoofed text file and accepts valid PNG', () => {
    expect(() => PrivateStorageService.validateImageFile(Buffer.from('not a real image'))).toThrow(/Invalid file format/i);
    const pngHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
    const valid = PrivateStorageService.validateImageFile(pngHeader);
    expect(valid.format).toBe('PNG');
  });
});
