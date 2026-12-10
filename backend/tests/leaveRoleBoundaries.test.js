const pool = require('../src/db/pool');
const WorkforceRepository = require('../src/modules/workforce/workforce.repository');
const AuditService = require('../src/core/audit/audit.service');
const LeaveService = require('../src/modules/workforce/leave.service');

jest.mock('../src/db/pool', () => ({ query: jest.fn() }));
jest.mock('../src/modules/workforce/workforce.repository', () => ({
  getLeaveRequestById: jest.fn(),
  updateLeaveRequest: jest.fn(),
  updateLeaveBalance: jest.fn(),
}));
jest.mock('../src/core/audit/audit.service', () => ({ record: jest.fn() }));

describe('leave approval role boundaries', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    WorkforceRepository.getLeaveRequestById.mockResolvedValue({
      id: 44,
      employee_id: 10,
      property_id: 2,
      leave_category_id: 1,
      total_days: 3,
      status: 'PENDING_MANAGER',
      start_date: '2026-12-10',
      end_date: '2026-12-12',
      request_code: 'LV-44',
    });
    WorkforceRepository.updateLeaveRequest.mockResolvedValue(undefined);
    WorkforceRepository.updateLeaveBalance.mockResolvedValue(undefined);
    pool.query.mockResolvedValue([]);
    pool.withTransaction = jest.fn();
    AuditService.record.mockResolvedValue(undefined);
  });

  test('MANAGER cannot exercise Operations Manager leave approval or escalation authority', async () => {
    const user = { id: 30, role: 'MANAGER', propertyId: 2 };

    await expect(LeaveService.reviewLeaveRequest(44, { action: 'APPROVED' }, user))
      .rejects.toMatchObject({ statusCode: 403 });
    await expect(LeaveService.escalateLeaveRequest(44, { reason: 'Please review' }, user))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(WorkforceRepository.updateLeaveRequest).not.toHaveBeenCalled();
  });

  test('Operations Manager can approve leave through five days but cannot act on longer requests', async () => {
    const user = { id: 31, role: 'OPERATIONS_MANAGER', propertyId: 2 };
    await LeaveService.reviewLeaveRequest(44, { action: 'APPROVED' }, user);
    expect(WorkforceRepository.updateLeaveRequest).toHaveBeenCalledWith(44, expect.objectContaining({ status: 'APPROVED' }));

    WorkforceRepository.getLeaveRequestById.mockResolvedValueOnce({
      id: 45, employee_id: 11, property_id: 2, total_days: 6, status: 'PENDING_ADMIN', start_date: '2026-12-10',
    });
    await expect(LeaveService.reviewLeaveRequest(45, { action: 'REJECTED' }, user))
      .rejects.toMatchObject({ statusCode: 403 });
  });
});
